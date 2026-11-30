import "server-only";
import OpenAI from 'openai';
import { database } from './mongodb';
import { requireAiConnection } from './ai-settings';
import { normalizeAiUsage, claudeRequest, parseClaudeResponse, claudeHttpError, decodeAiJsonContainers } from './ai-provider.mjs';
import { getTokenBudget, reserveTokens, settleTokens } from './ai-token-budget.mjs';

export async function generateExtractionJson({ connection, context = {}, stage, schema, instructions, content, maxTokens, validate, recover, providerOverride, timeoutMs = 240000 }) {
  const current = await requireAiConnection(providerOverride ? { provider: providerOverride } : undefined);
  if (current.provider !== connection.provider || current.model !== connection.model || current.key !== connection.key) throw new Error('AI configuration changed. Extraction stopped before the next call.');
  const { provider, model, key, metadata } = connection;
  const db = await database();
  const client = provider === 'openai' ? new OpenAI({ apiKey: key, maxRetries: 0, timeout: timeoutMs }) : null;
  const headers = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  const payload = provider === 'openai'
    ? { model, instructions, input: [{ role: 'user', content }], text: { format: { type: 'json_schema', name: stage, strict: true, schema } } }
    : claudeRequest({ model, instructions, schema, maxTokens, metadata, stage, content: content.map(item => item.type === 'input_file'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: item.file_data.split(',')[1] } }
      : item.type === 'input_image'
        ? { type: 'image', source: { type: 'base64', media_type: 'image/png', data: item.image_url.split(',')[1] } }
        : { type: 'text', text: item.text }) });
  let inputTokens = null;
  if ((await getTokenBudget(db)).limit !== null) {
    try {
      let count;
      if (provider === 'openai') count = await client.responses.inputTokens.count(payload);
      else {
        const { max_tokens, ...countPayload } = payload;
        void max_tokens;
        const http = await fetch('https://api.anthropic.com/v1/messages/count_tokens', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000), headers, body: JSON.stringify(countPayload) });
        if (!http.ok) throw new Error('Token counting failed.');
        count = await http.json();
      }
      if (!Number.isSafeInteger(count.input_tokens) || count.input_tokens < 0) throw new Error('Invalid token count.');
      // Claude documents counts as estimates. Keep extra room before reserving output.
      inputTokens = count.input_tokens + (provider === 'anthropic' ? Math.max(256, Math.ceil(count.input_tokens * 0.1)) : 0);
    } catch { throw new Error('AI input tokens could not be verified. Extraction blocked to protect your token limit.'); }
  }
  const reservation = await reserveTokens(db, inputTokens, provider === 'anthropic' ? payload.max_tokens : maxTokens);
  const startedAt = new Date();
  const record = { provider, model, stage, fileId: context.fileId || null, fileName: context.fileName || null, runId: context.runId || null, contentHash: context.contentHash || null, page: context.page || null, startedAt, status: 'started', budgetReservationId: reservation.id, reservedTokens: reservation.tokens, maxOutputTokens: reservation.outputTokens, ...normalizeAiUsage(provider, null) };
  // Durable intent before a potentially billable call. No automatic paid retries.
  let insertedId, response, status = 'failed', result, sent = false, rawOutput = '', failureReason = null;
  try {
    ({ insertedId } = await db.collection('ai_usage').insertOne(record));
    if (provider === 'openai') {
      sent = true;
      response = await client.responses.create({ ...payload, store: false, max_output_tokens: reservation.outputTokens });
      rawOutput = response.output_text || '';
      if (response.status !== 'completed') {
        status = response.status === 'incomplete' ? 'incomplete' : 'failed';
        if (!recover || status !== 'incomplete' || !rawOutput) throw new Error(`OpenAI extraction ended with status ${response.status}. Review output token limits before retrying.`);
      }
      if (!response.output_text) throw new Error('OpenAI returned no extraction text.');
      try { result = JSON.parse(response.output_text); } catch (error) { if (!recover) throw error; result = recover(rawOutput); }
    } else {
      sent = true;
      const http = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers, body: JSON.stringify({ ...payload, max_tokens: reservation.outputTokens }) });
      if (!http.ok) throw await claudeHttpError(http, key);
      response = await http.json();
      if (response.stop_reason === 'max_tokens') status = 'incomplete';
      const toolOutput = response.content?.find(item => item.type === 'tool_use' && item.name === 'register_extraction');
      rawOutput = toolOutput ? JSON.stringify(toolOutput.input) : (response.content || []).filter(item => item.type === 'text').map(item => item.text).join('\n');
      try { result = parseClaudeResponse(response); } catch (error) { if (!recover) throw error; result = recover(rawOutput); }
    }
    if (validate) {
      if (provider === 'anthropic') result = decodeAiJsonContainers(schema, result);
      const recoveryOutput = provider === 'anthropic' && typeof result?.entries === 'string' && schema.properties?.entries?.type === 'array'
        ? `{"entries":${result.entries}`
        : provider === 'anthropic' && result && typeof result === 'object' ? JSON.stringify(result) : rawOutput;
      try { result = validate(result); } catch (error) {
        if (!recover) throw error;
        try { result = validate(recover(recoveryOutput)); }
        catch {
          const detail = error.issues?.slice(0, 5).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ');
          throw new Error(`AI extraction output validation failed. ${detail || error.message}`);
        }
      }
    }
    if (status === 'incomplete' && recover) result = { ...result, complete: false, warnings: [...(result.warnings || []), 'Provider output limit reached; saved rows are partial.'] };
    status = status === 'incomplete' || result?.complete === false ? 'incomplete' : 'completed';
    await db.collection('ai_usage').updateOne({ _id: insertedId }, { $set: { parsedResult: result } });
    return result;
  } catch (error) {
    failureReason = String(error?.message || 'AI request failed.').replaceAll(key, '[redacted]').replace(/sk-ant-[\w-]+/g, '[redacted]').slice(0, 1500);
    if (error?.status) failureReason = `Provider request failed (HTTP ${Number(error.status)}).`;
    // SDK errors may contain key/request details. Never forward/log those objects.
    if (error instanceof SyntaxError) throw new Error(`${provider === 'openai' ? 'OpenAI' : 'Claude'} returned invalid extraction JSON.`);
    if (error?.status) throw Object.assign(new Error(`OpenAI extraction request failed (HTTP ${Number(error.status)}). Check API key, model access and account limits.`), { httpCode: Number(error.status) });
    const message = String(error.message || 'AI request failed.').replaceAll(key, '[redacted]');
    throw Object.assign(new Error(message), { name: error.name || 'Error', ...(error.httpCode ? { httpCode: error.httpCode } : {}) });
  } finally {
    await settleTokens(db, reservation, normalizeAiUsage(provider, response?.usage), sent);
    if (insertedId !== undefined) await db.collection('ai_usage').updateOne({ _id: insertedId }, { $set: {
      ...normalizeAiUsage(provider, response?.usage), status, finishedAt: new Date(), elapsedMs: Date.now() - startedAt.getTime(),
      requestId: response?.id || null, rawUsage: response?.usage || null,
      error: failureReason,
      rawOutput: rawOutput.slice(0, 1_000_000), rawOutputTruncated: rawOutput.length > 1_000_000,
    } });
  }
}
