import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/action/SecureAction";
import { getMcpServersAction } from "@/action/McpAction";
import McpManager from "@/component/mcp/McpManager";
import { getServerDictionary } from "@/i18n/server";
import type { McpServer } from "@/service/McpService";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerDictionary();
  return {
    title: `Packet Tools - ${t.mcp.title}`,
    description: t.mcp.subtitle,
  };
}

export default async function PageMcp() {
  const user = await getSessionUser();
  if (!user) redirect("/auth");

  const isAdmin = user.role === "ADMIN";
  const isStaff = user.role === "STAFF";
  if (!isAdmin && !isStaff) redirect("/dashboard");

  const canEdit = isAdmin || isStaff;
  const canDelete = isAdmin;

  const result = await getMcpServersAction();
  const servers: McpServer[] = result.success ? (result.data ?? []) : [];

  return (
    <div className="space-y-6 p-4 text-foreground md:p-6">
      <McpManager
        initialServers={servers}
        canEdit={canEdit}
        canDelete={canDelete}
        isAdmin={isAdmin}
      />
    </div>
  );
}
