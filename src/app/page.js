import Dashboard from "@/components/Dashboard";
import LoginPage from "@/components/LoginPage";
import { hasErpSession } from "@/lib/erp";

export const dynamic = "force-dynamic";

export default async function Home() {
  return (await hasErpSession()) ? <Dashboard /> : <LoginPage />;
}
