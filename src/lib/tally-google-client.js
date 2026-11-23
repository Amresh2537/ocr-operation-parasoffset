import 'server-only';
import { google } from 'googleapis';
import { getGoogleOAuthClient } from './google-oauth';

export async function tallySheetsClient() {
  let auth;
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    if (credentials.private_key) credentials.private_key = credentials.private_key.replace(/\\n/g, '\n');
    auth = new google.auth.GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  } else auth = await getGoogleOAuthClient({ background: true });
  if (!auth) throw Error('Connect Google in the application or configure a read-only service account before Sheet sync.');
  return google.sheets({ version: 'v4', auth });
}
