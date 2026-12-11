import { InvoiceWorkspace } from "@/app/invoices/[id]/InvoiceWorkspace";

export default async function QuoteEditorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <InvoiceWorkspace key={id} id={id} kind="quote" />;
}
