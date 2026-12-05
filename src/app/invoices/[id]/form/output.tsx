"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { useDocumentMail } from "@/components/mail/useDocumentMail";
import type { Customer, Invoice } from "@/lib/domain";
import { effectiveParty, prepareEInvoice, type EInvoiceError, type EInvoiceFormat } from "@/lib/einvoice";
import { recordEInvoiceCheck, type EInvoiceCheck } from "@/lib/einvoice/live";
import { OUTPUT_LABEL, type OutputChoice } from "@/lib/einvoice/readiness";
import { buildPdfFilename } from "@/lib/filename";
import { downloadPdf, printDocumentPdf } from "@/lib/pdf";
import { waitForInvoicePrintReady, withPrintLock } from "@/lib/printing";

/*
 * The ways a finished document leaves the app, unchanged from 747e308 and only gathered here so that finishing an
 * invoice is one step: the ordinary PDF is printed from the one document on the page (the live preview prints the
 * same bytes), the ZUGFeRD-PDF and the XRechnung go through the existing `export-einvoice` IPC, whose pinned
 * validator must succeed before anything is saved or attached. Findings of the validator are remembered as a check
 * (`recordEInvoiceCheck`) and shown at their fields until their value changes. Mail is never sent from here; the
 * compose dialog or the system's mail program lets the user send it.
 */

export type OutputMessage = { text: string; tone: "ok" | "error" | "info" };

const CANCELED: OutputMessage = { tone: "info", text: "Speichern abgebrochen, es wurde keine Datei gespeichert." };

type ExportResult = { ok: boolean; prepared?: boolean; canceled?: boolean; error?: string; errors?: EInvoiceError[]; attachment?: { id: string; name: string; size: number } };
type ExportApi = { exportEInvoice?: (payload: object) => Promise<ExportResult> };

const STRUCTURED_LABEL: Record<EInvoiceFormat, string> = { zugferd: "ZUGFeRD-PDF", xrechnung: "XRechnung-XML" };

export function useInvoiceOutput({ invoice, kind, de, customers, pdfPattern, setCheck, onFindings }: {
  invoice: Invoice;
  de: boolean;
  kind: "invoice" | "quote";
  customers: readonly Customer[];
  pdfPattern: string;
  /** Remembers the validator's (or the pre-check's) findings for the readiness, or forgets them after a success. */
  setCheck: (check: EInvoiceCheck | undefined) => void;
  /** Called after findings were recorded, so the layout can show them at their fields. */
  onFindings: () => void;
}) {
  const [busy, setBusy] = useState<OutputChoice | "mail" | null>(null);
  const [message, setMessage] = useState<OutputMessage | null>(null);
  /** While a PDF is printed, the preview shows the current input instead of the deferred one. */
  const [previewImmediate, setPreviewImmediate] = useState(false);
  const inFlight = useRef(false);
  const documentMail = useDocumentMail(({ warning, to }) => setMessage({ tone: "ok", text: warning || `Die E-Mail an ${to} wurde gesendet.` }));

  const begin = (what: OutputChoice | "mail") => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(what);
    setMessage(null);
    return true;
  };
  const end = () => {
    inFlight.current = false;
    setBusy(null);
    setPreviewImmediate(false);
  };

  /** Shows findings at their fields; `general` messages without a field stay in the output message. */
  const reject = useCallback((target: Invoice, format: EInvoiceFormat, findings: EInvoiceError[]) => {
    setCheck(recordEInvoiceCheck(target, format, findings.filter((finding) => finding.field)));
    const general = findings.filter((finding) => !finding.field).map((finding) => finding.message);
    setMessage({ tone: "error", text: general.length ? general.join(" ") : "Die Datei wurde nicht gespeichert. Die offenen Angaben stehen an ihren Feldern; Ihre Eingaben bleiben erhalten." });
    onFindings();
  }, [onFindings, setCheck]);

  /** The ordinary PDF: the same print as the live preview. */
  const savePdf = useCallback(async (target: Invoice = invoice) => {
    if (!begin("pdf")) return;
    setPreviewImmediate(true);
    const filename = buildPdfFilename(pdfPattern, target);
    const api = window.electronAPI;
    try {
      if (api?.printToPDF) {
        // The same function and options as the live PDF preview: what the preview shows is what is saved.
        const bytes = await withPrintLock(printDocumentPdf);
        if (!bytes) throw new Error("Die PDF konnte nicht erstellt werden.");
        if (api.saveDocument) {
          const result = await api.saveDocument({ filename, bytes });
          if (!result.ok && !result.canceled) throw new Error(result.error || "Speichern fehlgeschlagen.");
          if (result.ok) setMessage({ tone: "ok", text: "PDF gespeichert." });
          else setMessage(CANCELED);
        } else {
          downloadPdf(bytes, filename);
        }
      } else {
        await waitForInvoicePrintReady();
        const original = document.title;
        document.title = filename.replace(/\.pdf$/i, "");
        try { window.print(); } finally { document.title = original; }
      }
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "PDF-Erstellung fehlgeschlagen." });
    } finally {
      end();
    }
  }, [invoice, pdfPattern]);

  /** ZUGFeRD-PDF or XRechnung, checked by the pinned validator before it is saved or put into a mail. */
  const saveStructured = useCallback(async (format: EInvoiceFormat, delivery: "download" | "email" = "download", target: Invoice = invoice) => {
    const prepared = prepareEInvoice(target, format);
    if (!prepared.ok || !prepared.document) {
      reject(target, format, []);
      return;
    }
    const api = window.electronAPI as (typeof window.electronAPI & ExportApi) | undefined;
    if (!api?.exportEInvoice) {
      setMessage({ tone: "error", text: "Der geprüfte E-Rechnungsexport ist in der installierten Desktop-App verfügbar." });
      return;
    }
    if (!begin(delivery === "email" ? "mail" : format)) return;
    setCheck(undefined);
    const buyer = effectiveParty(target, "buyer").party;
    const email = {
      to: buyer.email || (buyer.electronicAddressScheme === "EM" ? buyer.electronicAddress : "") || "",
      subject: `${target.texts.documentTitle || "Rechnung"} ${target.invoiceNumber}`.trim(),
      body: `Anbei erhalten Sie die E-Rechnung ${target.invoiceNumber}.\n\n${target.sender.name}`,
    };
    const rejected = (exported: ExportResult) => reject(target, format, Array.isArray(exported.errors) && exported.errors.length
      ? exported.errors.filter((error) => typeof error?.message === "string").map((error) => ({ ...error, field: typeof error.field === "string" ? error.field : "" }))
      : [{ field: "", message: exported.error || "Die Datei konnte nicht erstellt werden." }]);
    try {
      // With a connected mailbox the validated file goes straight into a message the user sends from here.
      const direct = delivery === "email" && documentMail.available;
      const exported = await api.exportEInvoice({ format, document: prepared.document, delivery: direct ? "attach" : delivery, email: delivery === "email" && !direct ? email : undefined });
      if (direct) {
        if (exported.ok && exported.attachment) documentMail.composeWithAttachment({ to: email.to ?? "", subject: email.subject, text: email.body }, exported.attachment);
        else if (!exported.canceled) rejected(exported);
        return;
      }
      if (delivery === "email" && exported.ok && exported.prepared !== true) {
        setMessage({ tone: "error", text: "Diese App-Version hat keinen E-Mailentwurf bestätigt. Bitte die aktuelle Desktop-App verwenden." });
        return;
      }
      if (exported.ok) setMessage({ tone: "ok", text: delivery === "email"
        ? `${STRUCTURED_LABEL[format]} geprüft und als E-Mailentwurf vorbereitet. Bitte im E-Mailprogramm prüfen und selbst senden.`
        : `${STRUCTURED_LABEL[format]} geprüft und gespeichert.` });
      else if (exported.canceled) { if (delivery === "download") setMessage(CANCELED); }
      else rejected(exported);
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Export fehlgeschlagen. Bitte erneut versuchen." });
    } finally {
      end();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, reject, documentMail.available]);

  /** The ordinary PDF in a mail (own mailbox or the system's mail program). */
  const mailPdf = useCallback(async () => {
    if (!begin("mail")) return;
    setPreviewImmediate(true);
    // The address of this document (contact lines or its own e-invoice e-mail), as the e-invoice uses it; the profile
    // only when the document names none.
    const to = effectiveParty(invoice, "buyer").party.email
      || (invoice.customerId ? customers.find((customer) => customer.id === invoice.customerId)?.email : undefined) || "";
    const subject = `${invoice.texts.documentTitle} ${invoice.invoiceNumber}`.trim();
    const text = `${de ? "Sehr geehrte Damen und Herren" : "Dear Sir or Madam"},\n\n`
      + `${de ? "anbei erhalten Sie" : "Please find attached"} ${invoice.texts.documentTitle} ${invoice.invoiceNumber}.\n\n`
      + `${de ? "Mit freundlichen Grüßen" : "Best regards"},\n${invoice.sender.name}`;
    const filename = buildPdfFilename(pdfPattern, invoice);
    try {
      if (documentMail.available) {
        await withPrintLock(async () => {
          await waitForInvoicePrintReady();
          await documentMail.composeWithPrint({ to, subject, text }, filename);
        });
        return;
      }
      const emailInvoiceWithPdf = window.electronAPI?.emailInvoiceWithPdf;
      if (!emailInvoiceWithPdf) throw new Error("Ein E-Mailentwurf mit normaler PDF ist in der installierten Desktop-App verfügbar.");
      const result = await withPrintLock(async () => {
        await waitForInvoicePrintReady();
        return emailInvoiceWithPdf({ to, subject, body: text, filename });
      });
      if (!result?.ok) throw new Error(result?.error || "Der E-Mailentwurf mit normaler PDF konnte nicht vorbereitet werden.");
      setMessage({ tone: "ok", text: "E-Mailentwurf mit normaler PDF vorbereitet. Bitte im E-Mailprogramm prüfen und selbst senden." });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Die E-Mail mit PDF konnte nicht vorbereitet werden." });
    } finally {
      end();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, customers, pdfPattern, de, documentMail.available]);

  /** Saves the document in the chosen output (quotes always as PDF). */
  const save = useCallback((format: OutputChoice, target?: Invoice) => (kind === "quote" || format === "pdf" ? savePdf(target) : saveStructured(format, "download", target)), [kind, savePdf, saveStructured]);
  /** Puts the document in the chosen output into a mail. */
  const mail = useCallback((format: OutputChoice) => (kind === "quote" || format === "pdf" ? mailPdf() : saveStructured(format, "email")), [kind, mailPdf, saveStructured]);

  const mailLabel = documentMail.available ? "Per E-Mail senden" : "E-Mail vorbereiten";
  return {
    busy,
    message,
    setMessage,
    previewImmediate,
    save,
    mail,
    savePdf,
    mailAvailable: documentMail.available,
    mailLabel,
    saveLabel: (format: OutputChoice) => (kind === "quote" || format === "pdf" ? "PDF speichern" : `${OUTPUT_LABEL[format]} speichern`),
    dialog: documentMail.dialog as ReactNode,
  };
}
