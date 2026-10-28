import test from 'node:test';
import assert from 'node:assert/strict';
import { aiModelOptions, initialAiModel, PREFERRED_CLAUDE_MODEL } from '../src/lib/ai-model-options.mjs';

test('Haiku 5.5 can be selected before loading models; activation verifies access on the server', () => {
  const pending = aiModelOptions('anthropic');
  assert.equal(pending[0].id, PREFERRED_CLAUDE_MODEL);
  assert.equal(pending[0].selectable, true);
  assert.equal(pending[0].support, 'access_unverified');
  const listed = { id: PREFERRED_CLAUDE_MODEL, selectable: true, support: 'pdf_supported', maxOutputTokens: 128000 };
  const options = aiModelOptions('anthropic', [{ id: 'claude-other' }, listed]);
  assert.equal(options[0].id, PREFERRED_CLAUDE_MODEL);
  assert.equal(options[0].selectable, true);
  assert.equal(options[0].maxOutputTokens, 128000);
  assert.equal(options.filter(model => model.id === PREFERRED_CLAUDE_MODEL).length, 1);
  assert.equal(aiModelOptions('anthropic', [{ ...listed, selectable: false }])[0].selectable, false);
});

test('new Claude selections prefer Haiku while saved models and OpenAI options are preserved', () => {
  assert.equal(initialAiModel('anthropic', {}), PREFERRED_CLAUDE_MODEL);
  assert.equal(initialAiModel('anthropic', { model: 'claude-saved' }), 'claude-saved');
  assert.equal(initialAiModel('openai', {}), '');
  const models = [{ id: 'gpt-test' }];
  assert.equal(aiModelOptions('openai', models), models);
});
