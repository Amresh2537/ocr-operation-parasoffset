import "server-only";
import { database } from './mongodb';
import { listDrivePdfs, downloadDrivePdf } from './drive';
import { importPlateRegister, extractPlateImport } from './plate-import';
import { getAiPublicState } from './ai-settings';
import { MAX_PDF_BYTES } from './config';
import { runPlateAutomation } from './plate-automation.mjs';

export async function automatePlates(options) {
  const db = await database();
  return runPlateAutomation({ ...options, db, maxBytes: MAX_PDF_BYTES,
    list: link => listDrivePdfs(link, { plates: true }),
    aiReady: async () => { const ai = await getAiPublicState({ queueOnly: true }); return Boolean(ai.enabled && ai.model); },
    importFile: async file => (await importPlateRegister(db, {
      buffer: await downloadDrivePdf(file.driveFileId, { plates: true }), name: file.name, driveFileId: file.driveFileId,
      modifiedTime: file.modifiedTime, sourceLink: file.sourceLink, actor: file.actor, automaticExtraction: true,
    })).record,
    extract: id => extractPlateImport(db, id),
  });
}
