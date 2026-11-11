(() => {
  const actions = document.querySelector("#settings .actions");
  if (!actions) return;
  for (const [label, path, needsConfirmation] of [
    ["Backfill from 1 April", "/api/backfill", false],
    ["Full reconciliation (report only)", "/api/reconciliation", false],
    ["Set live cutover watermark", "/api/cutover", true],
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = label;
    button.addEventListener("click", async () => {
      if (needsConfirmation && !window.confirm("Set the watermark to Tally's current ALTERID? Earlier vouchers will stay in the report-only reconciliation queue.")) return;
      button.disabled = true;
      message(path === "/api/reconciliation" ? "Checking historical Tally vouchers in report-only mode…" : "Reading Tally's current ALTERID…");
      try {
        const result = await call(path, { method: "POST" });
        message(`${result.message}\n${result.sourceDocuments == null ? "" : `Source documents: ${result.sourceDocuments}\n`}Watermark: ${result.watermark}`);
        await load();
      } catch (error) { message(error.message || String(error), true); }
      finally { button.disabled = false; }
    });
    actions.append(button);
  }
  const progress = document.createElement('div');
  progress.className = 'message';
  progress.setAttribute('role', 'status');
  document.querySelector('.hero')?.after(progress);
  let polling = false;
  const pollStatus = async () => {
    if (polling) return;
    polling = true;
    try {
      const status = await call('/api/status', { signal: AbortSignal.timeout(5000) });
      if (!status.startedAt) {
        progress.textContent = `Bridge ${status.bridgeVersion} ready · Tally detail requests: maximum 20 vouchers`;
        progress.className = 'message show';
        return;
      }
      const downloaded = status.bytes ? ` · ${Math.round(status.bytes / 1024)} KB downloaded for this request` : '';
      progress.textContent = `Bridge ${status.bridgeVersion} · ${status.running ? 'Sync running' : 'Last sync'} · ${status.elapsedSeconds}s elapsed\n${status.message}\n${status.fetched || 0} vouchers fetched · ${status.uploaded || 0} acknowledged by app${downloaded}`;
      if (status.lanes) {
        const workers = Object.entries(status.lanes).map(([lane, state]) => `${lane === 'LIVE' ? 'Current data' : 'Backfill'}: ${state.running ? 'fetching' : state.stage || 'waiting'} · ${state.fetched || 0} fetched · ${state.uploaded || 0} received${status.processing?.[lane] ? ' · processing ERP queue' : ''}${state.processingError ? ` · ${state.processingError}` : ''}`);
        progress.textContent += `\n${workers.join('\n')}`;
      }
      progress.className = `message show${status.stage === 'failed' || status.stage === 'warning' ? ' error' : ''}`;
    } catch {
      progress.textContent = 'Cannot read live status from the local bridge. Check that its terminal is still running; progress is currently unknown.';
      progress.className = 'message show error';
    } finally { polling = false; }
  };
  pollStatus();
  setInterval(pollStatus, 1500);
})();
