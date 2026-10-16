import { rankOperationCandidates } from './operation-matcher.mjs';

const consonants = Object.fromEntries(Object.entries({'क':'k','ख':'kh','ग':'g','घ':'gh','ङ':'ng','च':'ch','छ':'chh','ज':'j','झ':'jh','ञ':'ny','ट':'t','ठ':'th','ड':'d','ढ':'dh','ण':'n','त':'t','थ':'th','द':'d','ध':'dh','न':'n','प':'p','फ':'ph','ब':'b','भ':'bh','म':'m','य':'y','र':'r','ल':'l','व':'v','श':'sh','ष':'sh','स':'s','ह':'h'}));
const vowels = {'अ':'a','आ':'a','इ':'i','ई':'i','उ':'u','ऊ':'u','ए':'e','ऐ':'ai','ओ':'o','औ':'au','ऋ':'ri'};
const marks = {'ा':'a','ि':'i','ी':'i','ु':'u','ू':'u','े':'e','ै':'ai','ो':'o','ौ':'au','ृ':'ri'};
export function romanize(value) {
  return String(value || '').replace(/[\u0900-\u097f]+/gu, word => {
    let output = '';
    for (const character of word) {
      if (consonants[character]) output += consonants[character] + 'a';
      else if (marks[character]) output = output.replace(/a$/, '') + marks[character];
      else if (character === '्') output = output.replace(/a$/, '');
      else if (vowels[character]) output += vowels[character];
      else if (character === 'ं' || character === 'ँ') output += 'n';
      else if (/[०-९]/u.test(character)) output += String(character.charCodeAt(0) - 0x966);
    }
    return output.replace(/a$/, '');
  });
}
export const normalizeJobText = value => romanize(value).normalize('NFKC').toLowerCase().replace(/([a-z])([0-9])/g, '$1 $2').replace(/([0-9])([a-z])/g, '$1 $2').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
const noise = new Set(['job','name','book','books','the','and','i','can','ups','no','pvt','ltd']);
const tokens = value => normalizeJobText(value).split(' ').filter(token => token.length > 1 && !noise.has(token));
const genericReferenceTokens = new Set(['set', 'lot', 'po', 'page', 'pages', 'component', 'reference', 'ref', 'no', 'number']);
function distinctiveReference(value) {
  return tokens(value).some(token => /[a-z]/.test(token) && !genericReferenceTokens.has(token));
}
function typoScore(a, b) {
  if (a === b) return 1;
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return 0;
  let row = Array.from({length:b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j-1]+1,row[j]+1,row[j-1]+Number(a[i-1]!==b[j-1]));
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length,b.length);
}
export function tokenJobScore(source, target) {
  const a = [...new Set(tokens(source))], b = [...new Set(tokens(target))];
  if (!a.length || !b.length) return 0;
  const overlap = a.reduce((sum, token) => sum + Math.max(0,...b.map(other => { const score=typoScore(token,other); return score >= .75 ? score : 0; })),0);
  return Math.min(1, overlap / a.length * .7 + overlap / Math.max(a.length,b.length) * .3);
}
const value = (card, keys) => keys.map(key => card?.[key]).find(item => item != null && String(item).trim()) || '';
export function cardFinancialYear(card) {
  if (card.financialYear || card.fy) return String(card.financialYear || card.fy);
  const text = String(card.date || card.createdAt || '');
  const iso = /^(\d{4})-(\d{2})/.exec(text);
  const local = /^\d{1,2}[/-](\d{1,2})[/-](\d{4})/.exec(text);
  const year = Number(iso?.[1] || local?.[2]), month = Number(iso?.[2] || local?.[1]);
  if (!year || !month) return 'FY unknown';
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}
export function normalizeJobCard(card) {
  if (card.raw && card.cardKey) return card;
  const jobCardNumber = Number(value(card,['jobCardNumber','jobCardNo','jobNumber','jobNo','productionJobNumber']));
  const names = [...new Set([card.jobName,card.name,card.title,card.jobTitle,...(card.jobNames || []).map(item=>item.name),...(card.productItems || []).map(item=>item.nameOfJob)].filter(Boolean))];
  const references = [card.reference,card.poNumber,card.po,card.purchaseOrder,card.oldJobNo,...(card.jobNames || []).flatMap(item=>[item.itemCode,item.poNumber]),...(card.productItems || []).flatMap(item=>[item.itemCode,item.poNumber])].filter(Boolean);
  const financialYear = cardFinancialYear(card);
  const cardId = String(card.id ?? card._id ?? '');
  const status = String(card.status || 'unknown');
  return { jobCardNumber, cardId, cardKey: `${cardId || jobCardNumber}:${financialYear}:${cardId ? '' : normalizeJobText(names.join(' '))}`, financialYear,
    jobNumber: String(value(card,['jobNumber','jobNo','productionJobNumber'])), clientName: String(value(card,['clientName','client','customerName','partyName'])),
    jobName: names.join(' | '), names, references, description: String(card.jobSpecDescription || card.description || ''), status,
    closed: /^(?:closed|completed|cancelled|canceled|archived)$/i.test(status), raw: card };
}
export function uniqueJobCards(rawCards) {
  return [...new Map(rawCards.map(card=>{const normalized=normalizeJobCard(card); return [normalized.cardKey,normalized];})).values()].filter(card=>Number.isSafeInteger(card.jobCardNumber)&&card.jobCardNumber>0);
}
export function hasJobNumber(source) {
  return Number.isSafeInteger(Number(source?.jobNumber)) && Number(source.jobNumber) > 0;
}
export function matchesJobNumber(card, source) {
  return hasJobNumber(source) && [card?.jobCardNumber, card?.jobNumber].some(number => Number(number) === Number(source.jobNumber));
}
export function candidateMatch(card, source) {
  const sourceName = source.jobNameSearch || source.jobName || '';
  const nameScore = Math.max(0,...card.names.map(name=>tokenJobScore(sourceName,name)),tokenJobScore(sourceName,card.description));
  const clientScore = source.clientName ? tokenJobScore(source.clientName,card.clientName) : 0;
  // A source such as "Pinwheel Book ..." includes a client token in its title.
  const combinedScore = tokenJobScore(sourceName,`${card.jobName} ${card.clientName}`);
  // Local set/lot numbers repeat across unrelated jobs and are not identity evidence.
  const sourceReference = source.reference || sourceName;
  const referenceScore = distinctiveReference(sourceReference) ? Math.max(0,...card.references.map(ref=>tokenJobScore(sourceReference,ref))) : 0;
  const idMatch = matchesJobNumber(card, source);
  const nameConflict = Boolean(sourceName && card.names.length && Math.max(nameScore, combinedScore) < .3) || Boolean(source.clientName && card.clientName && clientScore < .25);
  const textScore = Math.min(1, Math.max(nameScore,combinedScore,referenceScore, sourceName ? 0 : clientScore) + (clientScore >= .8 && sourceName ? .03 : 0));
  // A contradictory client/title cannot become a strong match through a reference.
  // Exact IDs remain visible for review even when their text conflicts.
  const score = nameConflict ? Math.min(textScore, .19) : textScore;
  return {nameScore,clientScore,score,idMatch,nameConflict};
}
export function cardConflictMessage(source, card) {
  return `PDF Job ${source.jobNumber || 'unknown'} “${source.jobName || source.jobNameSearch || 'name unknown'}” → JC ${card.jobCardNumber} (${card.financialYear}) “${card.clientName} / ${card.jobName || 'name unknown'}”: job name does not match. Check the PDF job number and original ERP Job Card.`;
}
export function validateCardIdentity(source, card) {
  const match = candidateMatch(card,source);
  return source.jobNumber && !match.idMatch && match.nameConflict ? cardConflictMessage(source,card) : null;
}
export function plannedOperation(card, source) {
  if (!source.processType) return null;
  const loads = card.raw.operationMachineLoads;
  if (!Array.isArray(loads)) return null;
  return rankOperationCandidates(loads.map((load,i)=>({operationId:i+1,operationName:load.operationName || '',machineName:load.machineName || ''})),source).confidence === 'high';
}
export function rankJobCandidates(cards,source) {
  const ranked = cards.map(card=>({...card,...candidateMatch(card,source),operationAvailable:plannedOperation(card,source),
    previousSuggestion: Number(source.previousJobCardNumber) === card.jobCardNumber && (!source.previousJobCardKey || source.previousJobCardKey === card.cardKey)}))
    .filter(card=>card.idMatch || card.score >= .2 || card.previousSuggestion)
    .sort((a,b)=> Number(b.idMatch)-Number(a.idMatch) || Number(a.closed)-Number(b.closed) || Number(a.nameConflict)-Number(b.nameConflict) || Number(b.operationAvailable===true)-Number(a.operationAvailable===true) || b.score-a.score);
  // A written Job No. is identity evidence. Name-only alternatives remain
  // available for manual review, but cannot replace it as the recommendation.
  const eligible = hasJobNumber(source) ? ranked.filter(card => card.idMatch) : ranked.filter(card => card.score >= .2);
  const best = eligible[0], runner = eligible[1];
  const autoSelected = Boolean(best && !best.nameConflict && !best.closed && best.operationAvailable !== false && (best.score >= .8 || (best.idMatch && !best.names.length)) && (!runner || best.score-runner.score >= .08));
  // Keep the listing's earlier recommendation visible for comparison, without
  // letting that cached number override fresh ranking or a written Job No.
  ranked.sort((a,b) => Number(b.idMatch)-Number(a.idMatch) || Number(b.previousSuggestion)-Number(a.previousSuggestion));
  return {cards:ranked, suggested:best || null, autoSelected, needsReview:!autoSelected};
}
export function jobSearchTerms(source) {
  const terms = [source.jobNumber ? String(source.jobNumber) : '',source.previousJobCardNumber ? String(source.previousJobCardNumber) : '',source.jobNameSearch,source.jobName,source.clientName,source.reference];
  for (const text of [source.jobNameSearch,source.jobName,source.reference]) {
    const normalized = normalizeJobText(text);
    const originalTokens = String(text || '').split(/[^\p{L}\p{N}]+/gu).filter(token => token.length > 1 && !noise.has(normalizeJobText(token)));
    terms.push(...originalTokens,normalized,...tokens(normalized));
  }
  return [...new Set(terms.filter(Boolean).map(String))].filter(term=>term.length>=2).slice(0,14);
}
export async function discoverJobCards(source, request) {
  const terms = jobSearchTerms(source);
  const responses=new Array(terms.length);
  // All searches deliberately omit FY/status constraints: preserve old and closed cards.
  // Refill each of the four slots as soon as it finishes. A slow search must
  // not prevent the other slots from starting their next terms.
  let nextTerm=0;
  await Promise.all(Array.from({length:Math.min(4,terms.length)},async()=>{
    while(nextTerm<terms.length){
      const index=nextTerm++;
      responses[index]=await request(`/api/job-cards?${new URLSearchParams({search:terms[index]})}`);
    }
  }));
  for (const result of responses) if (result.code!==200 || !Array.isArray(result.body)) throw Object.assign(new Error(`ERP Job Card read failed (HTTP ${result.code}).`), { reasonCode: 'erp_lookup_failed', httpCode: result.code });
  let cards = uniqueJobCards(responses.flatMap(result=>result.body));
  // Some ERP search endpoints do not index nested titles / PO / item references.
  // Index the unfiltered inventory locally when search misses a strong name match.
  if ((hasJobNumber(source) && !cards.some(card => matchesJobNumber(card, source))) || (source.previousJobCardNumber && !cards.some(card => card.jobCardNumber === Number(source.previousJobCardNumber) && (!source.previousJobCardKey || source.previousJobCardKey === card.cardKey))) || !cards.some(card=>{ const match = candidateMatch(card,source); return !card.closed && !match.nameConflict && match.score>=.75; })) {
    const inventory = await request('/api/job-cards');
    if (inventory.code!==200 || !Array.isArray(inventory.body)) throw Object.assign(new Error(`ERP candidate inventory could not be verified (HTTP ${inventory.code}). Try manual search.`), { reasonCode: 'erp_lookup_failed', httpCode: inventory.code });
    cards = uniqueJobCards([...cards.map(card=>card.raw),...inventory.body]);
  }
  return {...rankJobCandidates(cards,source),terms};
}
export function operationAvailability(operations,source) {
  const result = rankOperationCandidates(operations,source);
  const missing = Boolean(source.processType && !result.suggestions.some(item => item.score >= .9));
  const message = missing ? `${source.processType} operation is not available on this Job Card. Available: ${operations.map(op=>`${op.operationName} (pending ${op.pendingQty ?? '?'} ${op.unit || ''})`).join(', ') || 'none'}. Check the original PDF and Job Card, or plan the operation in ERP.` : '';
  return {state:missing?'operation_not_in_erp':result.ambiguous?'needs_review':'available',message,result};
}
export function publicJobCard(card) {
  const { raw, ...publicCard } = card;
  void raw;
  return publicCard;
}
export function selectCardVersion(cards, source) {
  const same = cards.filter(card => card.jobCardNumber === Number(source.jobCardNumber));
  const selected = source.jobCardKey ? same.find(card => card.cardKey === source.jobCardKey) : same.length === 1 ? same[0] : null;
  if (!selected) throw new Error(same.length > 1 ? `JC ${source.jobCardNumber} exists in multiple FYs. Select and confirm the exact FY.` : 'Selected ERP Job Card could not be verified.');
  return selected;
}
export function scopeCardOperations(rawOperations,card,sameNumberCards) {
  if (sameNumberCards.length<=1) return rawOperations;
  const loads=card.raw.operationMachineLoads || [];
  const ids=new Set(loads.map(load=>load.loadId).filter(Boolean));
  if (!ids.size) throw new Error(`JC ${card.jobCardNumber} exists in multiple FYs. ERP operation rows cannot be scoped to the selected FY; verify the card in ERP.`);
  return rawOperations.filter(operation=>ids.has(operation.loadId));
}
