import { createServerFn } from "@tanstack/react-start";

export type SendQuoteEmailInput = {
  projectId: number;
  /** base64-encoded PDF bytes from html2pdf on the client */
  pdfBase64: string;
};

export const sendQuoteEmail = createServerFn({ method: "POST" })
  .inputValidator((input: SendQuoteEmailInput) => input)
  .handler(async ({ data }): Promise<{ ok: boolean; message: string }> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("send a quote to a customer");

    const apiKey =
      process.env.RESEND_API_KEY ?? process.env.AIS_RESEND_API_KEY ?? null;
    if (!apiKey) {
      return {
        ok: false,
        message:
          "Email service not configured. Add RESEND_API_KEY to send emails.",
      };
    }

    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, pricingSettings } = await import(
      "@/server/db/schema"
    );
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [project] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, data.projectId));
    if (!project) return { ok: false, message: "Project not found." };

    const [quote] = await db
      .select()
      .from(quotes)
      .where(eq(quotes.projectId, project.id));
    if (!quote)
      return { ok: false, message: "No quote found for this project." };

    // The shared readiness rule — never only the disabled button.
    const { readinessFor } = await import("@/server/quoteReadiness");
    const { readinessError } = await import("@/lib/draftIntake");
    const notReady = readinessError(await readinessFor({ quoteId: quote.id }));
    if (notReady) return { ok: false, message: notReady };

    const [settings] = await db.select().from(pricingSettings);
    const fromEmail = settings?.companyEmail ?? "estimating@candelasystems.com";
    const companyName = settings?.companyName ?? "Candela Systems";

    const toEmail = project.contactEmail;
    if (!toEmail) {
      return {
        ok: false,
        message:
          "No contact email on this project. Add one in edit mode first.",
      };
    }

    const { Resend } = await import("resend");
    const resend = new Resend(apiKey);

    const pdfBuffer = Buffer.from(data.pdfBase64, "base64");

    const { error } = await resend.emails.send({
      from: `${companyName} <${fromEmail}>`,
      to: [toEmail],
      subject: `Quote ${quote.quoteNumber} — ${project.name}`,
      html: `
        <p>Dear ${project.contactPerson ?? project.customer},</p>
        <p>Please find attached your LED lighting retrofit quote for <strong>${project.name}</strong>.</p>
        <p>Quote reference: <strong>${quote.quoteNumber}</strong><br/>
        Site: ${project.address}, ${project.city}, ${project.state}</p>
        <p>Please review the attached document and don't hesitate to reach out with any questions.</p>
        <p>Best regards,<br/>${companyName}<br/>${settings?.companyPhone ?? ""}</p>
      `,
      attachments: [
        {
          filename: `${quote.quoteNumber}.pdf`,
          content: pdfBuffer,
        },
      ],
    });

    if (error) {
      console.error("[sendQuoteEmail] Resend error:", error);
      return { ok: false, message: `Email failed: ${error.message}` };
    }

    return { ok: true, message: `Quote emailed to ${toEmail}.` };
  });
