import { requireErpSession } from '@/lib/erp';
import { pdfErpMasterRequest } from '@/lib/pdf-erp-cache';
import { searchErpJobCards } from '@/lib/erp-card-search.mjs';
import { uniqueJobCards, publicJobCard } from '@/lib/job-card-match.mjs';
import { exactPlateCandidates } from '@/lib/plate-erp';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    await requireErpSession();
    const params = new URL(request.url).searchParams;
    const search = (params.get('search') || '').trim();
    const cardKey = params.get('cardKey');
    if (search.length > 1000 || (cardKey && cardKey.length > 1000)) throw new Error('Job Card search is too long.');
    let cards, total;
    if (search) {
      const result = await searchErpJobCards(search, {}, pdfErpMasterRequest);
      cards = result.cards; total = result.total;
    } else {
      const result = await pdfErpMasterRequest('/api/job-cards');
      if (result.code !== 200 || !Array.isArray(result.body)) throw new Error('ERP Job Card inventory could not be loaded. Try again.');
      cards = uniqueJobCards(result.body);
      total = cards.length;
      if (!cardKey) cards = cards.sort((a, b) => Number(a.closed) - Number(b.closed) || b.jobCardNumber - a.jobCardNumber).slice(0, 100);
    }
    if (cardKey) {
      const card = cards.find(card => card.cardKey === cardKey);
      if (!card) throw new Error('Selected ERP Job Card could not be verified. Search again.');
      const candidates = await exactPlateCandidates([card.raw], {}, (method, path) => {
        if (method !== 'GET') throw new Error('Job Card search is read-only.');
        return pdfErpMasterRequest(path);
      });
      return Response.json({ card: candidates[0] });
    }
    return Response.json({ cards: cards.map(publicJobCard), total });
  } catch (error) { return errorResponse(error, 400); }
}
