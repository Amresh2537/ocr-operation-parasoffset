// Bound the bytes retained from both Google SDK and public-link downloads.
export async function readPdfStream(body, { maxBytes, contentLength, signal, validatePdf = true }) {
  const reader = body?.getReader?.();
  const iterator = reader ? null : body?.[Symbol.asyncIterator]?.();
  const cancel = () => {
    if (reader) void reader.cancel().catch(() => {});
    else if (body?.destroy) body.destroy();
    else void iterator?.return?.().catch(() => {});
  };
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason || new Error('PDF download timed out.'));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    signal?.throwIfAborted();
    if (Number(contentLength) > maxBytes) throw new Error('PDF exceeds the 15 MB extraction limit.');
    if (!reader && !iterator) throw new Error('Downloaded PDF is empty.');
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await Promise.race([reader ? reader.read() : iterator.next(), aborted]);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('PDF exceeds the 15 MB extraction limit.');
      chunks.push(Buffer.from(value));
    }
    const buffer = Buffer.concat(chunks, bytes);
    if (!bytes) throw new Error('Downloaded PDF is empty.');
    if (validatePdf && buffer.subarray(0, 4).toString() !== '%PDF') throw new Error('Drive download did not return a valid PDF.');
    return buffer;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader?.releaseLock();
  }
}
