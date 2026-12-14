export interface SampleSpec {
  fileName: string;
  blob: Blob;
  suggestedExpiryDate: string | null;
}

function addDaysISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to generate sample image blob'));
          return;
        }
        resolve(blob);
      },
      'image/png',
      1,
    );
  });
}

function createCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  return [canvas, ctx];
}

async function generateReceiptSample(): Promise<SampleSpec> {
  const [canvas, ctx] = createCanvas(800, 1120);
  ctx.fillStyle = '#FAFAFA';
  ctx.fillRect(0, 0, 800, 1120);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('CEDAR & BEAN BISTRO', 400, 96);

  ctx.font = '24px monospace';
  ctx.fillStyle = '#334155';
  ctx.fillText('412 Market Street, San Francisco', 400, 140);
  ctx.fillText('Tel: (415) 555-0194', 400, 174);

  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(70, 210);
  ctx.lineTo(730, 210);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#0F172A';
  ctx.font = '26px monospace';
  ctx.fillText('RECEIPT  Order ID: ORD-77412-CB', 70, 260);
  ctx.fillText('Date: 12/08/2026    10:42 AM', 70, 300);
  ctx.fillText('Card: VISA **** 4829', 70, 340);

  ctx.beginPath();
  ctx.moveTo(70, 375);
  ctx.lineTo(730, 375);
  ctx.stroke();

  const rows: Array<[string, string]> = [
    ['2x Oat Cortado', '$11.50'],
    ['1x Sourdough Avocado Toast', '$14.00'],
    ['1x Smoked Salmon Brioche', '$16.50'],
    ['1x Cardamom Bun', '$5.75'],
  ];

  let y = 435;
  ctx.font = '28px monospace';
  for (const [label, price] of rows) {
    ctx.textAlign = 'left';
    ctx.fillText(label, 70, y);
    ctx.textAlign = 'right';
    ctx.fillText(price, 730, y);
    y += 58;
  }

  ctx.beginPath();
  ctx.moveTo(70, y + 10);
  ctx.lineTo(730, y + 10);
  ctx.stroke();

  y += 70;
  ctx.fillStyle = '#334155';
  ctx.textAlign = 'left';
  ctx.fillText('Subtotal', 70, y);
  ctx.textAlign = 'right';
  ctx.fillText('$47.75', 730, y);

  y += 50;
  ctx.textAlign = 'left';
  ctx.fillText('Sales Tax (8.5%)', 70, y);
  ctx.textAlign = 'right';
  ctx.fillText('$4.06', 730, y);

  y += 74;
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 38px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('TOTAL PAID', 70, y);
  ctx.textAlign = 'right';
  ctx.fillText('$51.81', 730, y);

  ctx.textAlign = 'center';
  ctx.font = '24px sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText('Thank you for dining with us!', 400, 1020);

  return {
    fileName: 'sample-bistro-receipt.png',
    blob: await canvasToBlob(canvas),
    suggestedExpiryDate: null,
  };
}

async function generateTicketSample(): Promise<SampleSpec> {
  const [canvas, ctx] = createCanvas(900, 1180);
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, 900, 1180);

  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, 900, 170);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('EURORAIL EXPRESS BOARDING PASS', 60, 82);
  ctx.font = '24px monospace';
  ctx.fillStyle = '#94A3B8';
  ctx.fillText('E-TICKET CONFIRMATION   PNR: XR94821K', 60, 130);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 44px sans-serif';
  ctx.fillText('LONDON ST PANCRAS  ->  PARIS NORD', 60, 260);

  ctx.font = '28px monospace';
  ctx.fillStyle = '#1E293B';
  ctx.fillText('Departure Date: 12/19/2026   08:31 AM', 60, 330);
  ctx.fillText('Passenger: ALEX MORGAN', 60, 386);
  ctx.fillText('Coach: 04      Seat: 12A (Window)', 60, 442);
  ctx.fillText('Platform: 09   Gate closes 20 min prior', 60, 498);
  ctx.fillText('Ticket No: TKT-8840219', 60, 554);
  ctx.fillText('Total Fare Paid: €89.00', 60, 610);

  // Barcode-like clean graphic (high contrast, won't confuse OCR)
  ctx.fillStyle = '#0F172A';
  for (let i = 0; i < 44; i++) {
    const w = (i % 3 === 0 ? 10 : i % 2 === 0 ? 5 : 3);
    ctx.fillRect(60 + i * 17, 710, w, 140);
  }

  ctx.font = '24px monospace';
  ctx.fillStyle = '#475569';
  ctx.fillText('PNR XR94821K   VALID FOR STANDARD PREMIER', 60, 900);
  ctx.fillText('Ref: BKG-2026-99412   Carry photo ID for boarding.', 60, 950);

  return {
    fileName: 'sample-train-ticket.png',
    blob: await canvasToBlob(canvas),
    suggestedExpiryDate: addDaysISO(5),
  };
}

async function generateNoteSample(): Promise<SampleSpec> {
  const [canvas, ctx] = createCanvas(900, 1100);
  ctx.fillStyle = '#FEFCE8';
  ctx.fillRect(0, 0, 900, 1100);

  // Notebook horizontal rules
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  for (let y = 170; y < 1040; y += 64) {
    ctx.beginPath();
    ctx.moveTo(60, y);
    ctx.lineTo(840, y);
    ctx.stroke();
  }

  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText('STUDY NOTE: DISTRIBUTED CONSENSUS', 70, 110);

  ctx.font = '30px sans-serif';
  ctx.fillStyle = '#0F172A';
  const lines = [
    'Lecture Summary - Week 9 Exam Prep',
    '',
    '1. RAFT Leader Election:',
    '   - Followers increment term if heartbeat times out',
    '   - Candidate wins with majority quorum votes',
    '',
    '2. Log Replication & Safety:',
    '   - Entries committed once replicated on majority',
    '   - CAP Theorem: choose Consistency vs Availability',
    '',
    'TODO: Review Paxos vs Raft diagram before Dec 22',
    'Study Group Room 304B at 4:00 PM',
  ];

  let y = 220;
  for (const line of lines) {
    ctx.fillText(line, 70, y);
    y += 64;
  }

  return {
    fileName: 'sample-study-note.png',
    blob: await canvasToBlob(canvas),
    suggestedExpiryDate: null,
  };
}

async function generateWarrantySample(): Promise<SampleSpec> {
  const [canvas, ctx] = createCanvas(920, 1080);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 920, 1080);

  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 6;
  ctx.strokeRect(36, 36, 848, 1008);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 40px sans-serif';
  ctx.fillText('MANUFACTURER WARRANTY CERTIFICATE', 76, 128);

  ctx.font = '28px sans-serif';
  ctx.fillStyle = '#334155';
  ctx.fillText('AeroSound Electronics Inc. — Protection Plan', 76, 182);

  ctx.font = '30px monospace';
  ctx.fillStyle = '#0F172A';
  const fields = [
    'Product: AeroSound Pro ANC Headphones',
    'Model No: AS-PRO-2025',
    'Serial No: SN-AS9028-44X',
    'Invoice Ref: INV-2024-8841',
    'Purchase Price: $299.00',
    'Coverage Period: 24 Months Full Guarantee',
    `Warranty Valid Until: ${addDaysISO(12)}`,
    '',
    'Covers battery degradation, hinge defects,',
    'and active noise cancellation hardware.',
    'Support: warranty@aerosound.example',
  ];

  let y = 290;
  for (const f of fields) {
    ctx.fillText(f, 76, y);
    y += 62;
  }

  return {
    fileName: 'sample-warranty-card.png',
    blob: await canvasToBlob(canvas),
    suggestedExpiryDate: addDaysISO(12),
  };
}

async function generateSettingsSample(): Promise<SampleSpec> {
  const [canvas, ctx] = createCanvas(820, 1140);
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, 820, 1140);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText('System Settings', 64, 110);

  const items: Array<[string, string]> = [
    ['Wi-Fi Network', 'StudioMesh_5GHz (Connected)'],
    ['Device Storage', '48.2 GB used of 128 GB'],
    ['Software Version', 'OS Build 2026.12.4'],
    ['Security Patch', 'December 2026'],
    ['Local Backup', 'Enabled · Encrypted'],
    ['Bluetooth', 'Paired (3 devices)'],
    ['Battery Health', '96% Peak Capacity'],
  ];

  let y = 180;
  for (const [title, sub] of items) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(56, y, 708, 108);
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.strokeRect(56, y, 708, 108);

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText(title, 84, y + 44);

    ctx.fillStyle = '#475569';
    ctx.font = '24px monospace';
    ctx.fillText(sub, 84, y + 84);
    y += 126;
  }

  return {
    fileName: 'sample-settings-screen.png',
    blob: await canvasToBlob(canvas),
    suggestedExpiryDate: null,
  };
}

export async function generateSampleScreenshots(): Promise<SampleSpec[]> {
  return Promise.all([
    generateReceiptSample(),
    generateTicketSample(),
    generateNoteSample(),
    generateWarrantySample(),
    generateSettingsSample(),
  ]);
}
