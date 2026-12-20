const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");

const FONT_DIR = path.join(__dirname, "..", "public", "fonts");
const COLORS = {
  ink: "#171313",
  header: "#241A1A",
  red: "#E20D18",
  cream: "#F5F2F0",
  blush: "#FCE8E8",
  line: "#E4DCD8",
  muted: "#5C534F",
  white: "#FFFFFF",
};

function registerFonts(doc) {
  doc.registerFont("Sans", path.join(FONT_DIR, "InstrumentSans-Regular.ttf"));
  doc.registerFont("Sans-Medium", path.join(FONT_DIR, "InstrumentSans-Medium.ttf"));
  doc.registerFont("Sans-Bold", path.join(FONT_DIR, "InstrumentSans-Bold.ttf"));
}

function dash(value) {
  if (value === null || value === undefined || String(value).trim() === "") return "—";
  return String(value);
}

function formatDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function drawHeader(doc, title, subtitle, note) {
  doc.rect(0, 0, doc.page.width, 78).fill(COLORS.ink);
  doc.fillColor(COLORS.white).font("Sans-Bold").fontSize(16).text(title, 36, 22, {
    width: doc.page.width - 72,
  });
  doc.fillColor("#E8E2DF").font("Sans").fontSize(9).text(subtitle, 36, 46, {
    width: doc.page.width - 72,
  });
  if (note) {
    doc.fillColor(COLORS.muted).font("Sans").fontSize(9).text(note, 36, 92, {
      width: doc.page.width - 72,
    });
  }
}

function fieldGrid(doc, pairs, startY) {
  const colW = (doc.page.width - 72 - 16) / 2;
  let y = startY;
  for (let i = 0; i < pairs.length; i += 2) {
    const left = pairs[i];
    const right = pairs[i + 1];
    const leftH = blockHeight(doc, left[1], colW);
    const rightH = right ? blockHeight(doc, right[1], colW) : 0;
    const h = Math.max(leftH, rightH, 36);
    drawField(doc, 36, y, colW, h, left[0], left[1]);
    if (right) drawField(doc, 36 + colW + 16, y, colW, h, right[0], right[1]);
    y += h + 8;
  }
  return y;
}

function blockHeight(doc, value, width) {
  doc.font("Sans").fontSize(10);
  return Math.max(36, doc.heightOfString(dash(value), { width: width - 16 }) + 24);
}

function drawField(doc, x, y, w, h, label, value) {
  doc.roundedRect(x, y, w, h, 4).fill(COLORS.cream);
  doc.fillColor(COLORS.red).font("Sans-Bold").fontSize(8).text(label.toUpperCase(), x + 8, y + 6, {
    width: w - 16,
  });
  doc.fillColor(COLORS.ink).font("Sans").fontSize(10).text(dash(value), x + 8, y + 18, {
    width: w - 16,
  });
}

function writePdf(filePath, draw, options = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: options.layout || "portrait", margin: 36, bufferPages: true });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);
    registerFonts(doc);
    draw(doc);
    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i += 1) {
      doc.switchToPage(i);
      doc.fillColor(COLORS.muted).font("Sans").fontSize(8).text(
        `AppointmentHQ  ·  Page ${i + 1} of ${pages.count}  ·  Share buyer details only with the authorised client.`,
        36,
        doc.page.height - 28,
        { width: doc.page.width - 72, align: "left" }
      );
    }
    doc.end();
    stream.on("finish", () => resolve(filePath));
    stream.on("error", reject);
  });
}

function buyerPairs(lead) {
  return [
    ["Appointment ID", lead.appointment_id],
    ["Date Sent", formatDate(lead.date_sent)],
    ["Client / Company", lead.client_name],
    ["Buyer Name", lead.buyer_name],
    ["Email Address", lead.email],
    ["Phone Number", lead.phone],
    ["Preferred Location", lead.preferred_location],
    ["Buyer Budget", lead.buyer_budget],
    ["Property Type", lead.property_type],
    ["Finance Position", lead.finance_position],
    ["Buying Timeframe", lead.buying_timeframe],
    ["Lead Source", lead.lead_source],
    ["Qualification Notes", lead.call_notes],
    ["Client Feedback / Outcome", lead.client_feedback],
    ["Follow-up / Next Step", lead.follow_up],
  ];
}

async function writeHandoverPdf(filePath, { client, lead }) {
  await writePdf(filePath, (doc) => {
    drawHeader(
      doc,
      "APPOINTMENT HQ  |  QUALIFIED APPOINTMENT",
      "Prepared by dotMD  |  Buyer details and call notes for the assigned client.",
      "This handover uses the Buyer Register columns from the monthly lead report. Only a qualified appointment that has been sent is included."
    );
    doc.fillColor(COLORS.ink).font("Sans-Bold").fontSize(13).text(client.company_name, 36, 118);
    doc.fillColor(COLORS.muted).font("Sans").fontSize(10).text(
      `${dash(client.contact_name)}  ·  ${dash(client.email)}  ·  Package ${dash(client.package)}`,
      36,
      136
    );
    fieldGrid(doc, buyerPairs({ ...lead, client_name: client.company_name }), 164);
  });
  return filePath;
}

function drawTableHeader(doc, y, columns) {
  doc.rect(36, y, doc.page.width - 72, 22).fill(COLORS.red);
  let x = 40;
  doc.fillColor(COLORS.white).font("Sans-Bold").fontSize(7);
  for (const col of columns) {
    doc.text(col.label, x, y + 7, { width: col.width - 4 });
    x += col.width;
  }
  return y + 22;
}

async function writeCyclePdf(filePath, { client, cycle, leads, sentCount }) {
  await writePdf(filePath, (doc) => {
    const target = Number(client.monthly_target || 0);
    const remaining = Math.max(0, target - sentCount);
    const achievement = target ? Math.round((sentCount / target) * 100) : 0;
    const status =
      client.status !== "Active" ? "Inactive" : sentCount >= target && target > 0 ? "Target met" : "In progress";
    const contentW = doc.page.width - 72;

    drawHeader(
      doc,
      "APPOINTMENT HQ  |  CLIENT MONTHLY REPORT",
      "Prepared by dotMD  |  Qualified buyer appointments sent during this billing cycle.",
      "Counts appointments with status Qualified & Sent and a Date Sent in the cycle. The layout follows the Monthly Summary and Buyer Register."
    );

    doc.rect(36, 112, 190, 52).fill(COLORS.header);
    doc.fillColor(COLORS.white).font("Sans-Bold").fontSize(8).text("BILLING CYCLE", 48, 122);
    doc.font("Sans").fontSize(11).text(`${formatDate(cycle.start)} – ${formatDate(cycle.end)}`, 48, 138);

    const stats = [
      ["Sent", String(sentCount)],
      ["Target", String(target || "—")],
      ["Remaining", String(remaining)],
      ["Achievement", `${achievement}%`],
    ];
    const statW = (contentW - 202) / 4;
    stats.forEach((stat, i) => {
      const x = 238 + i * statW;
      doc.rect(x, 112, statW - 8, 52).fill(COLORS.cream);
      doc.fillColor(COLORS.muted).font("Sans-Bold").fontSize(8).text(stat[0].toUpperCase(), x + 8, 120, {
        width: statW - 24,
      });
      doc.fillColor(COLORS.red).font("Sans-Bold").fontSize(16).text(stat[1], x + 8, 136, { width: statW - 24 });
    });

    doc.rect(36, 180, contentW, 22).fill(COLORS.ink);
    doc.fillColor(COLORS.white).font("Sans-Bold").fontSize(9).text("CLIENT DELIVERY", 46, 186);

    const summaryCols = [
      ["Client / Company", client.company_name],
      ["Client Type", client.client_type],
      ["Package", client.package],
      ["Monthly Target", String(target || "—")],
      ["Appointments Sent", String(sentCount)],
      ["Remaining", String(remaining)],
      ["Achievement", `${achievement}%`],
      ["Status", status],
    ];
    let y = 210;
    const cellW = contentW / 4;
    summaryCols.forEach((row, i) => {
      const x = 36 + (i % 4) * cellW;
      const rowY = y + Math.floor(i / 4) * 44;
      doc.rect(x, rowY, cellW - 6, 40).fill(i % 2 === 0 ? COLORS.cream : COLORS.blush);
      doc.fillColor(COLORS.muted).font("Sans-Bold").fontSize(7).text(row[0].toUpperCase(), x + 8, rowY + 7, {
        width: cellW - 22,
      });
      doc.fillColor(COLORS.ink).font("Sans").fontSize(10).text(dash(row[1]), x + 8, rowY + 20, { width: cellW - 22 });
    });

    y = 310;
    doc.rect(36, y, contentW, 22).fill(COLORS.ink);
    doc.fillColor(COLORS.white).font("Sans-Bold").fontSize(9).text("BUYER REGISTER", 46, y + 6);
    y += 30;

    const columns = [
      { label: "Appointment ID", width: 82 },
      { label: "Date Sent", width: 58 },
      { label: "Buyer Name", width: 78 },
      { label: "Email", width: 128 },
      { label: "Phone", width: 68 },
      { label: "Location", width: 64 },
      { label: "Budget", width: 50 },
      { label: "Type", width: 52 },
      { label: "Finance", width: 58 },
      { label: "Notes", width: contentW - 638 },
    ];

    y = drawTableHeader(doc, y, columns);

    if (!leads.length) {
      doc.fillColor(COLORS.muted).font("Sans").fontSize(10).text(
        "No qualified appointments recorded for this cycle.",
        40,
        y + 10
      );
      return;
    }

    leads.forEach((lead, index) => {
      const notes = dash(lead.call_notes);
      doc.font("Sans").fontSize(8);
      const noteH = doc.heightOfString(notes, { width: columns[9].width - 6 });
      const rowH = Math.max(26, noteH + 12);
      if (y + rowH > doc.page.height - 48) {
        doc.addPage();
        y = 40;
        y = drawTableHeader(doc, y, columns);
      }
      if (index % 2 === 0) doc.rect(36, y, contentW, rowH).fill("#FBF8F6");
      const values = [
        lead.appointment_id,
        formatDate(lead.date_sent),
        lead.buyer_name,
        lead.email,
        lead.phone,
        lead.preferred_location,
        lead.buyer_budget,
        lead.property_type,
        lead.finance_position,
        notes,
      ];
      let x = 40;
      doc.fillColor(COLORS.ink).font("Sans").fontSize(8);
      values.forEach((value, i) => {
        doc.text(dash(value), x, y + 6, { width: columns[i].width - 6 });
        x += columns[i].width;
      });
      y += rowH;
    });

    y += 16;
    if (y > doc.page.height - 80) {
      doc.addPage();
      y = 40;
    }
    doc.fillColor(COLORS.muted).font("Sans").fontSize(8).text(
      "Only appointments marked Qualified & Sent with a Date Sent in this cycle are counted. Client feedback is included only when supplied.",
      36,
      y,
      { width: contentW }
    );
  }, { layout: "landscape" });
  return filePath;
}

module.exports = { writeHandoverPdf, writeCyclePdf };
