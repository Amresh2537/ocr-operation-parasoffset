import { pdfViewPaths } from '@/lib/pdf-navigation.mjs';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function PdfPage({ params }) {
  const { view } = await params;
  if (!Object.values(pdfViewPaths).includes(`/pdf/${view}`)) notFound();
  return null;
}
