"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDocumentMail } from "@/components/mail/useDocumentMail";
import type { Attachment, Customer, Invoice } from "@/lib/domain";
import { effectiveParty, prepareEInvoice, type EInvoiceError, type EInvoiceFormat } from "@/lib/einvoice";
import { recordEInvoiceCheck, type EInvoiceCheck } from "@/lib/einvoice/live";
import { OUTPUT_LABEL, type OutputChoice } from "@/lib/einvoice/readiness";
import { buildPdfFilename } from "@/lib/filename";
import { formatBytes, mailApi, type ExternalDraft, type MailAttachmentRef } from "@/lib/mail";
import { downloadPdf, printDocumentPdf } from "@/lib/pdf";
import { waitForInvoicePrintReady, withPrintLock } from "@/lib/printing";

/*
 * The ways a finished document leaves the app, unchanged from 747e308 and only gathered here so that finishing an
 * invoice is one step: the ordinary PDF is printed from the one document on the page (the live preview prints the
 * same bytes), the ZUGFeRD-PDF and the XRechnung go through the existing `export-einvoice` IPC, whose pinned
 * validator must succeed before anything is saved or attached. Findings of the validator are remembered as a check
 * (`recordEInvoiceCheck`) and shown at their fields until their value changes. Mail is never sent from here; the
 * compose dialog or the system's mail program lets the user send it.
 *
 * A mail carries every file the document needs, the same in both ways: the ordinary PDF; the validated ZUGFeRD-PDF;
 * the validated XRechnung-XML with the ordinary PDF to read; and the files attached to the document. They are held by
 * the desktop app (by id, checked bytes) and go either into the compose dialog of the connected mailbox („Per E-Mail
 * senden“) or into a new, unsent message of the computer's mail program („Im Mailprogramm öffnen“, the way of 1.4
 * without a mailbox). A file that cannot be added stops the whole draft with a message; none is left out silently.
 */

export type OutputMessage = { text: string; tone: "ok" | "error" | "info"; /** A way to try again after a failure. */ retry?: { label: string; run: () => void } };
export type MailWay = "mailbox" | "program";

const CANCELED: OutputMessage = { tone: "info", text: "Speichern abgebrochen, es wurde keine Datei gespeichert." };

type ExportResult = { ok: boolean; prepared?: boolean; canceled?: boolean; error?: string; errors?: EInvoiceError[]; attachment?: { id: string; name: string; size: number } };
type ExportApi = { exportEInvoice?: (payload: object) => Promise<ExportResult> };

const STRUCTURED_LABEL: Record<EInvoiceFormat, string> = { zugferd: "ZUGFeRD-PDF", xrechnung: "XRechnung-XML" };

export function useInvoiceOutput({ invoice, kind, de, customers, pdfPattern, setCheck, onFindings, onMailed }: {
  invoice: Invoice;
  de: boolean;
  kind: "invoice" | "quote";
  customers: readonly Customer[];
  pdfPattern: string;
  /** Remembers the validator's (or the pre-check's) findings for the readiness, or forgets them after a success. */
  setCheck: (check: EInvoiceCheck | undefined) => void;
  /** Called after findings were recorded, so the layout can show them at their fields. */
  onFindings: () => void;
  /** Called once the document was sent from the mailbox or handed to the mail program as a draft. */
  onMailed?: () => void;
}) {
  const [busy, setBusy] = useState<OutputChoice | "mail" | null>(null);
  const [message, setMessage] = useState<OutputMessage | null>(null);
  /** While a PDF is printed, the preview shows the current input instead of the deferred one. */
  const [previewImmediate, setPreviewImmediate] = useState(false);
  const inFlight = useRef(false);
  const mailed = useRef(onMailed);
  useEffect(() => { mailed.current = onMailed; }, [onMailed]);
  const documentMail = useDocumentMail(({ warning, to }) => {
    setMessage({ tone: "ok", text: warning || `Die E-Mail an ${to} wurde gesendet.` });
    mailed.current?.();
  });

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

  /**
   * The document in a mail, by the mailbox („mailbox“) or the computer's mail program („program“). The files are held
   * first (all or none), then the compose dialog opens or the mail program gets the draft. Nothing is sent here.
   */
  const mailDocument = useCallback(async (format: OutputChoice, way: MailWay) => {
    const api = window.electronAPI as (typeof window.electronAPI & ExportApi) | undefined;
    const bridge = mailApi();
    if (!api || !bridge) {
      setMessage({ tone: "error", text: "E-Mails mit Anhang gibt es in der installierten Desktop-App. Speichern Sie hier die Datei und hängen Sie sie selbst an." });
      return;
    }
    const structured: EInvoiceFormat | null = kind === "invoice" && format !== "pdf" ? format : null;
    const prepared = structured ? prepareEInvoice(invoice, structured) : null;
    if (structured && (!prepared?.ok || !prepared.document)) { reject(invoice, structured, []); return; }
    if (way === "program" && !bridge.openExternalDraft) { await legacyProgramMail(format); return; }
    if (!begin("mail")) return;
    setCheck(undefined);
    setPreviewImmediate(true);
    const held: MailAttachmentRef[] = [];
    const release = () => { if (held.length) void bridge.discardAttachments(held.map((item) => item.id)); held.length = 0; };
    const retry = { label: "Erneut versuchen", run: () => { void mailDocument(format, way); } };
    try {
      // 1. The document itself: validated e-invoice (the pinned validator must succeed) and/or the ordinary PDF.
      if (structured && prepared?.document) {
        if (!api.exportEInvoice) throw new Error("Der geprüfte E-Rechnungsexport ist in der installierten Desktop-App verfügbar.");
        const exported = await api.exportEInvoice({ format: structured, document: prepared.document, delivery: "attach" });
        if (!exported.ok || !exported.attachment) {
          if (exported.canceled) return;
          reject(invoice, structured, Array.isArray(exported.errors) && exported.errors.length
            ? exported.errors.filter((error) => typeof error?.message === "string").map((error) => ({ ...error, field: typeof error.field === "string" ? error.field : "" }))
            : [{ field: "", message: exported.error || "Die Datei konnte nicht erstellt werden." }]);
          return;
        }
        held.push(exported.attachment);
      }
      if (!structured || structured === "xrechnung") {
        // The ordinary PDF; with an XRechnung it is the copy to read, the XML is the invoice.
        const printed = await withPrintLock(async () => {
          await waitForInvoicePrintReady();
          return bridge.attachPrint(buildPdfFilename(pdfPattern, invoice));
        });
        if (!printed.ok) throw new Error(printed.error || "Die PDF konnte nicht für die E-Mail erstellt werden.");
        held.push(printed.attachment);
      }
      // 2. The files attached to the document, from the attachments folder, checked against their SHA-256.
      const own = (invoice.attachments ?? []).filter((item): item is Attachment & { file: NonNullable<Attachment["file"]> } => !!item.file);
      const embedded = (invoice.attachments ?? []).filter((item) => !item.file);
      if (embedded.length) throw new Error(`${embedded.map((item) => `„${item.name}“`).join(", ")} ${embedded.length === 1 ? "ist" : "sind"} noch nicht als Datei gespeichert und ${embedded.length === 1 ? "lässt" : "lassen"} sich nicht anhängen. Bitte unter „Anhänge“ speichern und neu hinzufügen.`);
      if (own.length) {
        if (!bridge.attachStored) throw new Error("Die Anhänge der Rechnung lassen sich mit dieser App-Version nicht anhängen.");
        const stored = await bridge.attachStored(own.map((item) => ({ file: item.file, name: item.name })), held.map((item) => item.id));
        if (!stored.ok) throw new Error(stored.error || "Die Anhänge der Rechnung konnten nicht angehängt werden.");
        held.push(...stored.attachments);
      }
      const message = mailMessage(format);
      // 3. Into the mailbox's compose dialog, or into the mail program.
      if (way === "mailbox") {
        documentMail.composeWithAttachments(message, [...held]);
        held.length = 0;
        return;
      }
      const opened = await bridge.openExternalDraft!({ to: message.to, subject: message.subject, text: message.text, attachmentIds: held.map((item) => item.id) });
      if (!opened.ok) throw new Error(opened.error || "Der Entwurf konnte nicht erstellt werden.");
      held.length = 0;
      setMessage({ tone: "ok", text: draftText(opened) });
      mailed.current?.();
    } catch (error) {
      setMessage({ tone: "error", text: `${error instanceof Error ? error.message : "Die E-Mail konnte nicht vorbereitet werden."} Es wurde nichts gesendet.`, retry });
    } finally {
      release();
      end();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, kind, customers, pdfPattern, de, documentMail.available, reject]);

  /** Recipient, subject and text of the mail for this document. */
  const mailMessage = (format: OutputChoice) => {
    const buyer = effectiveParty(invoice, "buyer").party;
    const profileEmail = invoice.customerId ? customers.find((customer) => customer.id === invoice.customerId)?.email : undefined;
    const structured = kind === "invoice" && format !== "pdf";
    // An e-invoice goes to the e-invoice address when it is an e-mail address (profile „E-Rechnung an“), else to the
    // e-mail of this document; the ordinary PDF goes to the e-mail of this document (contact lines or its own).
    const to = (structured && buyer.electronicAddressScheme === "EM" && buyer.electronicAddress) || buyer.email || profileEmail || "";
    const title = invoice.texts.documentTitle || (kind === "quote" ? "Angebot" : "Rechnung");
    const subject = `${title} ${invoice.invoiceNumber}`.trim();
    const what = format === "xrechnung" ? `${title} ${invoice.invoiceNumber} als XRechnung (XML) mit einer PDF zum Lesen`
      : format === "zugferd" && kind === "invoice" ? `${title} ${invoice.invoiceNumber} als E-Rechnung (ZUGFeRD-PDF)`
        : `${title} ${invoice.invoiceNumber}`;
    const greeting = invoice.recipient.salutation?.trim() || (de ? "Sehr geehrte Damen und Herren" : "Dear Sir or Madam");
    const text = de
      ? `${greeting},\n\nanbei erhalten Sie ${what.replace(/\s+/g, " ").trim()}.\n\nMit freundlichen Grüßen\n${invoice.sender.name}`
      : `${greeting},\n\nplease find attached ${what.replace(/\s+/g, " ").trim()}.\n\nBest regards,\n${invoice.sender.name}`;
    return { to, subject, text };
  };

  /** Before 1.5.1 the desktop app had no `openExternalDraft`: the one-file drafts of 1.4 (kept for that case). */
  const legacyProgramMail = async (format: OutputChoice) => {
    if (kind === "invoice" && format !== "pdf") { await saveStructured(format, "email"); return; }
    const emailInvoiceWithPdf = window.electronAPI?.emailInvoiceWithPdf;
    if (!emailInvoiceWithPdf || !begin("mail")) return;
    const message = mailMessage(format);
    try {
      const result = await withPrintLock(async () => {
        await waitForInvoicePrintReady();
        return emailInvoiceWithPdf({ to: message.to, subject: message.subject, body: message.text, filename: buildPdfFilename(pdfPattern, invoice) });
      });
      if (!result?.ok) throw new Error(result?.error || "Der E-Mailentwurf mit normaler PDF konnte nicht vorbereitet werden.");
      setMessage({ tone: "ok", text: "E-Mailentwurf mit normaler PDF vorbereitet. Noch nicht gesendet: Bitte im E-Mailprogramm prüfen und selbst senden." });
      mailed.current?.();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Die E-Mail mit PDF konnte nicht vorbereitet werden." });
    } finally {
      end();
    }
  };

  /** Saves the document in the chosen output (quotes always as PDF). */
  const save = useCallback((format: OutputChoice, target?: Invoice) => (kind === "quote" || format === "pdf" ? savePdf(target) : saveStructured(format, "download", target)), [kind, savePdf, saveStructured]);
  /** Puts the document in the chosen output into a mail: the mailbox when it can send, otherwise the mail program. */
  const mail = useCallback((format: OutputChoice, way?: MailWay) => mailDocument(kind === "quote" ? "pdf" : format, way ?? (documentMail.available ? "mailbox" : "program")), [kind, mailDocument, documentMail.available]);

  const mailLabel = documentMail.available ? "Per E-Mail senden" : "Im Mailprogramm öffnen";
  return {
    busy,
    message,
    setMessage,
    previewImmediate,
    save,
    mail,
    savePdf,
    mailAvailable: documentMail.available,
    /** The computer's mail program can get a draft (desktop app). */
    programAvailable: typeof window !== "undefined" && !!window.electronAPI?.mail,
    mailLabel,
    saveLabel: (format: OutputChoice) => (kind === "quote" || format === "pdf" ? "PDF speichern" : `${OUTPUT_LABEL[format]} speichern`),
    dialog: documentMail.dialog as ReactNode,
  };
}

/** What the user is told after the mail program got the draft: it is not sent, and which files it carries. */
function draftText(draft: ExternalDraft): string {
  const files = draft.attachments.map((item) => `${item.name} (${formatBytes(item.size)})`).join(", ");
  const where = draft.method === "apple-mail" ? "Entwurf in Apple Mail geöffnet"
    : draft.method === "eml-opened" ? "Entwurf im Mailprogramm geöffnet"
      : `Kein Mailprogramm hat den Entwurf geöffnet. Die Datei „${draft.file}“ mit allen Anhängen liegt im gezeigten Ordner; öffnen Sie sie mit Ihrem Mailprogramm`;
  return `${where}. Noch nicht gesendet: Bitte dort prüfen und selbst senden. Angehängt: ${files}.`;
}
