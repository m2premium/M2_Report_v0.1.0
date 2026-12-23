import PDFDocument from 'pdfkit';
import { formatBillingMoney } from '../../shared/config/currency.ts';
import type { SubscriptionRequestRecord } from '../../shared/types/subscriptionRequest.ts';

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'Not available';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not available';
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

/**
 * Generates a printable PDF copy of a manual subscription renewal or plan-change request.
 * Security guarantee: NEVER includes passwords, tokens, or authentication credentials.
 */
export async function generateSubscriptionRequestPdfBuffer(
  req: SubscriptionRequestRecord,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 44,
      info: {
        Title: `M2 Report Subscription Request ${req.requestReference}`,
        Author: 'M2 Report Platform',
        Subject:
          req.requestType === 'SUBSCRIBE'
            ? 'New Organization Subscription Request'
            : req.requestType === 'CHANGE_PLAN'
              ? 'Subscription Change Plan Request'
              : 'Subscription Renewal Request',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const margin = 44;
    const width = doc.page.width - margin * 2;

    // Header Banner
    doc.rect(margin, margin, width, 64).fill('#0F2D6B');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(13.5)
      .text(
        req.requestType === 'SUBSCRIBE'
          ? 'M2 REPORT — NEW ORGANIZATION SUBSCRIPTION REQUEST'
          : 'M2 REPORT — SUBSCRIPTION RENEWAL / CHANGE PLAN REQUEST',
        margin + 16,
        margin + 16,
        { width: width - 32 },
      );
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#DBEAFE')
      .text(
        `Reference: ${req.requestReference}   |   Status: ${req.status.replace(/_/g, ' ')}   |   Submitted: ${fmtDate(req.submittedAt ?? req.createdAt)}`,
        margin + 16,
        margin + 39,
        { width: width - 32 },
      );

    let y = margin + 84;

    const drawSectionHeader = (title: string) => {
      if (y > doc.page.height - 140) {
        doc.addPage();
        y = margin;
      }
      doc.rect(margin, y, width, 22).fill('#EFF6FF');
      doc
        .fillColor('#1E3A8A')
        .font('Helvetica-Bold')
        .fontSize(10)
        .text(title.toUpperCase(), margin + 10, y + 6);
      y += 30;
    };

    const drawRow = (label: string, value: string) => {
      if (y > doc.page.height - 80) {
        doc.addPage();
        y = margin;
      }
      doc
        .fillColor('#475569')
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(label, margin + 8, y, { width: 175 });
      doc
        .fillColor('#0F172A')
        .font('Helvetica')
        .fontSize(9.5)
        .text(value || '—', margin + 190, y, { width: width - 200 });
      y += Math.max(18, doc.heightOfString(value || '—', { width: width - 200 }) + 8);
      doc
        .moveTo(margin, y - 3)
        .lineTo(margin + width, y - 3)
        .lineWidth(0.5)
        .strokeColor('#E2E8F0')
        .stroke();
    };

    drawSectionHeader('1. Organization Details');
    drawRow('Organization Name', req.organizationName);
    drawRow('Organization UID (Immutable)', req.organizationUid);
    drawRow('Organization Email', req.organizationEmail);
    drawRow('Phone Contact', req.organizationPhone ?? 'Not provided');
    y += 10;

    drawSectionHeader('2. Subscription Details');
    drawRow(
      'Request Type',
      req.requestType === 'SUBSCRIBE'
        ? 'NEW ORGANIZATION SUBSCRIPTION'
        : req.requestType === 'CHANGE_PLAN'
          ? 'CHANGE TO ANOTHER PLAN'
          : 'RENEW EXISTING PLAN',
    );
    drawRow('Current Plan', req.currentPlanName ?? 'No active plan');
    drawRow(
      'Current Start / Expiry',
      `${fmtDate(req.currentStartsAt)}  →  ${fmtDate(req.currentExpiresAt)}`,
    );
    drawRow(
      'Current User Limit',
      req.currentMaxUsers ? `${req.currentMaxUsers} org users (Team Admin excluded)` : '—',
    );
    drawRow('Requested Plan', req.requestedPlanName);
    drawRow(
      'Requested Duration',
      `${req.requestedDurationMonths} ${req.requestedDurationMonths === 1 ? 'Month' : 'Months'}`,
    );
    drawRow(
      'Requested User Limit',
      `${req.requestedMaxUsers} org users (Team Admin excluded)`,
    );
    if (req.configuredPriceCents && req.configuredCurrency) {
      drawRow(
        'Configured Plan Price',
        formatBillingMoney(req.configuredPriceCents, req.configuredCurrency),
      );
    }
    y += 10;

    drawSectionHeader('3. Manual Bank Payment Evidence');
    if (req.paymentReference) {
      drawRow('M2 Payment Reference', req.paymentReference);
    }
    if (req.paymentAccountSnapshot) {
      drawRow(
        'Destination Bank Account',
        `${req.paymentAccountSnapshot.bankName} (${req.paymentAccountSnapshot.accountType})`,
      );
      drawRow('Account Name', req.paymentAccountSnapshot.accountName);
      drawRow('Account Number', req.paymentAccountSnapshot.accountNumber);
      drawRow(
        'Payment Instructions',
        req.paymentAccountSnapshot.paymentInstructions,
      );
      if (req.paymentAccountSnapshot.altAccountNumber) {
        drawRow(
          'Alternative Account',
          `${req.paymentAccountSnapshot.altBankName ?? ''} — ${req.paymentAccountSnapshot.altAccountName ?? ''} (${req.paymentAccountSnapshot.altAccountNumber})`,
        );
      }
    }
    drawRow(
      'Amount Paid',
      formatBillingMoney(req.amountPaidCents, req.currency),
    );
    drawRow('Currency', req.currency);
    drawRow('Bank Transaction Reference', req.bankTransactionReference);
    drawRow('Payment Date', fmtDate(req.paymentDate));
    drawRow(
      'Payment Receipt Attachment',
      req.receiptFileName
        ? `${req.receiptFileName} (${req.receiptMimeType ?? 'file'})`
        : 'No receipt file attached',
    );
    if (req.receiptSha256) {
      drawRow('Receipt Integrity Digest', req.receiptSha256.slice(0, 32) + '...');
    }
    drawRow(
      'Payment Verification Status',
      req.paymentVerificationStatus,
    );
    if (req.paymentVerifiedAt) {
      drawRow('Verified At', fmtDate(req.paymentVerifiedAt));
    }
    if (req.paymentVerificationNotes) {
      drawRow('Verification Notes', req.paymentVerificationNotes);
    }
    y += 10;

    drawSectionHeader('4. Declaration & Review Notes');
    drawRow(
      'Terms & Conditions Accepted',
      req.termsAccepted ? 'Yes — Accepted by submitting Team Admin' : 'No',
    );
    drawRow(
      'Payment Accuracy Declared',
      req.accuracyDeclared ? 'Yes — Declared accurate' : 'No',
    );
    if (req.notes) {
      drawRow('Additional Notes', req.notes);
    }
    if (req.rejectionReason) {
      drawRow('Rejection Reason', req.rejectionReason);
    }

    y += 18;
    doc
      .fillColor('#64748B')
      .font('Helvetica-Oblique')
      .fontSize(8)
      .text(
        'Notice: Submission of this form does not automatically activate or renew any subscription. Activation occurs only after independent manual bank payment verification and explicit approval by an authorized M2 Report Super Admin. For security, no organization passwords or authentication tokens are stored or printed in this document.',
        margin,
        y,
        { width },
      );

    doc.end();
  });
}
