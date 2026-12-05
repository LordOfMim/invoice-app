import { InvoiceWorkspace } from "./InvoiceWorkspace";

export default async function InvoiceEditorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // A new document is a new workspace: messages, findings and touched fields never carry over from the previous one.
  return <InvoiceWorkspace key={id} id={id} />;
}

