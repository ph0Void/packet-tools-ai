import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/action/SecureAction";
import { getServerDictionary } from "@/i18n/server";
import ContainerlabWorkspace from "@/component/containerlab/ContainerlabWorkspace";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerDictionary();
  return {
    title: `Packet Tools - ${t.dashboard.metadata.containerlab.title}`,
    description: t.dashboard.metadata.containerlab.description,
  };
}

export default async function PageContainerlab({
  searchParams,
}: {
  searchParams: Promise<{ lab?: string | string[] }>;
}) {
  const [{ lab }, user] = await Promise.all([searchParams, getSessionUser()]);
  if (!user) redirect("/auth");

  const valorLab = Array.isArray(lab) ? lab[0] : lab;
  const initialLab = valorLab?.trim() ? valorLab.trim() : null;
  const canManage = user.role === "ADMIN" || user.role === "STAFF";
  return <ContainerlabWorkspace canManage={canManage} initialLab={initialLab} />;
}
