import { redirect } from 'next/navigation';
import { pdfViewPaths } from '@/lib/pdf-navigation.mjs';

export default function PdfHome() {
  redirect(pdfViewPaths.overview);
}
