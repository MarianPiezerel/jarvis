"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { AgentEditor, EMPTY_AGENT } from "@/components/agent-editor";

export default function NewAgentPage() {
  return (
    <>
      <Link href="/agents" className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" /> Agents
      </Link>
      <PageHeader title="New agent" subtitle="JARVIS can delegate to it as soon as it is saved and enabled." />
      <div className="card p-6">
        <AgentEditor mode="create" initial={EMPTY_AGENT} initialGrants={{}} />
      </div>
    </>
  );
}
