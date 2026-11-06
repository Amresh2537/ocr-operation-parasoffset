import { redirect } from 'next/navigation';
import { dispatchViewPaths } from '@/lib/dispatch-navigation.mjs';

export default function DispatchHome() {
  redirect(dispatchViewPaths.daily);
}
