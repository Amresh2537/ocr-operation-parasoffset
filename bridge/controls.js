(() => {
  const actions = document.querySelector("#settings .actions");
  if (!actions) return;
  for (const [label, path, needsConfirmation] of [
    ["Full reconciliation (report only)", "/api/reconciliation", false],
    ["Set live cutover watermark", "/api/cutover", true],
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = label;
    button.addEventListener("click", async () => {
      if (needsConfirmation && !window.confirm("Set the watermark to Tally's current ALTERID? Earlier vouchers will stay in the report-only reconciliation queue.")) return;
      setBusy(true);
      message(path === "/api/reconciliation" ? "Checking historical Tally vouchers in report-only mode…" : "Reading Tally's current ALTERID…");
      try {
        const result = await call(path, { method: "POST" });
        message(`${result.message}\n${result.sourceDocuments == null ? "" : `Source documents: ${result.sourceDocuments}\n`}Watermark: ${result.watermark}`);
        await load();
      } catch (error) { message(error.message || String(error), true); }
      finally { setBusy(false); }
    });
    actions.append(button);
  }
})();
