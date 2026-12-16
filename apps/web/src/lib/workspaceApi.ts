/**
 * Real Google Workspace API Integrations (Client-Side Bearer Token)
 * - Google Sheets API v4: Create Master Workbook, Auto-Add Branch Tab, Two-Way Stock Sync
 * - Google Drive API v3: List Drive Files, Upload Encrypted/JSON Backup Archive Snapshot
 * - Google Forms API v1: Create Pre-Order / Restock Feedback Form, Read Live Responses
 */

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface SheetTabMeta {
  sheetId: number;
  title: string;
}

export interface FormResponseSummary {
  responseId: string;
  lastSubmittedTime: string;
  answers: Array<{ questionId: string; value: string }>;
}

function authHeaders(accessToken: string, extra?: Record<string, string>) {
  return {
    Authorization: `Bearer ${accessToken}`,
    ...extra,
  };
}

// ============================================================================
// GOOGLE SHEETS API v4
// ============================================================================

export async function createOmnichannelMasterSpreadsheet(
  accessToken: string,
  title: string,
  branchTabNames: string[]
): Promise<{ spreadsheetId: string; spreadsheetUrl: string; tabs: SheetTabMeta[] }> {
  const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: authHeaders(accessToken, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      properties: { title },
      sheets: branchTabNames.map((tabName) => ({
        properties: { title: tabName },
      })),
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google Sheets gagal membuat workbook (${res.status}): ${errText}`);
  }
  const data = await res.json();
  const tabs: SheetTabMeta[] = (data.sheets ?? []).map((s: { properties: SheetTabMeta }) => ({
    sheetId: s.properties.sheetId,
    title: s.properties.title,
  }));
  return {
    spreadsheetId: data.spreadsheetId,
    spreadsheetUrl: data.spreadsheetUrl,
    tabs,
  };
}

export async function fetchSpreadsheetTabs(
  accessToken: string,
  spreadsheetId: string
): Promise<{ title: string; tabs: SheetTabMeta[] }> {
  const safeId = encodeURIComponent(spreadsheetId.trim());
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${safeId}?fields=properties.title,sheets.properties(sheetId,title)`,
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) {
    throw new Error(`Gagal membaca metadata Google Sheets (${res.status}).`);
  }
  const data = await res.json();
  return {
    title: data.properties?.title || 'Spreadsheet',
    tabs: (data.sheets ?? []).map((s: { properties: SheetTabMeta }) => ({
      sheetId: s.properties.sheetId,
      title: s.properties.title,
    })),
  };
}

export async function addBranchTabToSpreadsheet(
  accessToken: string,
  spreadsheetId: string,
  tabName: string
): Promise<void> {
  const safeId = encodeURIComponent(spreadsheetId.trim());
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${safeId}:batchUpdate`,
    {
      method: 'POST',
      headers: authHeaders(accessToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        requests: [{ addSheet: { properties: { title: tabName } } }],
      }),
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gagal menambahkan tab cabang di Sheets (${res.status}): ${errText}`);
  }
}

export async function pushBranchStockToSheet(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  rows: Array<Array<string | number>>
): Promise<{ updatedCells: number }> {
  const safeId = encodeURIComponent(spreadsheetId.trim());
  const range = encodeURIComponent(`'${tabName}'!A1:I${rows.length + 1}`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${safeId}/values/${range}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: authHeaders(accessToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ values: rows }),
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gagal push stok ke Google Sheets (${res.status}): ${errText}`);
  }
  const data = await res.json();
  return { updatedCells: data.updatedCells ?? 0 };
}

export async function pullBranchStockFromSheet(
  accessToken: string,
  spreadsheetId: string,
  tabName: string
): Promise<string[][]> {
  const safeId = encodeURIComponent(spreadsheetId.trim());
  const range = encodeURIComponent(`'${tabName}'!A1:I200`);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${safeId}/values/${range}`,
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) {
    throw new Error(`Gagal membaca tab '${tabName}' dari Google Sheets (${res.status}).`);
  }
  const data = await res.json();
  return (data.values ?? []) as string[][];
}

// ============================================================================
// GOOGLE DRIVE API v3
// ============================================================================

export async function listDriveFiles(accessToken: string): Promise<DriveFileItem[]> {
  const res = await fetch(
    'https://www.googleapis.com/drive/v3/files?pageSize=12&orderBy=modifiedTime%20desc&fields=files(id,name,mimeType,modifiedTime,webViewLink)',
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) {
    throw new Error(`Gagal memuat daftar file Google Drive (${res.status}).`);
  }
  const data = await res.json();
  return (data.files ?? []) as DriveFileItem[];
}

export async function uploadBackupSnapshotToDrive(
  accessToken: string,
  fileName: string,
  jsonContent: string
): Promise<{ id: string; name: string }> {
  const boundary = 'niagaomni_backup_boundary_2026';
  const metadata = JSON.stringify({
    name: fileName,
    mimeType: 'application/json',
  });
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name',
    {
      method: 'POST',
      headers: authHeaders(accessToken, {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      }),
      body,
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gagal mengunggah snapshot ke Google Drive (${res.status}): ${errText}`);
  }
  return await res.json();
}

// ============================================================================
// GOOGLE FORMS API v1
// ============================================================================

export async function createPreOrderGoogleForm(
  accessToken: string,
  title: string,
  branchLabels?: string[]
): Promise<{ formId: string; responderUri: string; title: string }> {
  const createRes = await fetch('https://forms.googleapis.com/v1/forms', {
    method: 'POST',
    headers: authHeaders(accessToken, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      info: {
        title,
        documentTitle: title,
      },
    }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`Gagal membuat Google Form (${createRes.status}): ${errText}`);
  }
  const form = await createRes.json();
  const safeFormId = encodeURIComponent(String(form.formId).trim());
  const branchOptions = (
    branchLabels && branchLabels.length > 0
      ? branchLabels
      : [
          'Cabang Jakarta Pusat (JKT-01)',
          'Cabang Bandung Dago (BDG-02)',
          'Cabang Surabaya Gubeng (SBY-03)',
        ]
  ).map((label) => ({ value: label }));

  // Add Pre-Order / Restock request questions via batchUpdate
  const updateRes = await fetch(`https://forms.googleapis.com/v1/forms/${safeFormId}:batchUpdate`, {
    method: 'POST',
    headers: authHeaders(accessToken, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      requests: [
        {
          updateFormInfo: {
            info: {
              description:
                'Formulir pemesanan Pre-Order & permintaan restock cabang. Tim Restocker cabang terdekat akan menghubungi Anda via WhatsApp Business resmi.',
            },
            updateMask: 'description',
          },
        },
        {
          createItem: {
            item: {
              title: 'Nama Lengkap & Nomor WhatsApp Aktif',
              questionItem: { question: { required: true, textQuestion: {} } },
            },
            location: { index: 0 },
          },
        },
        {
          createItem: {
            item: {
              title: 'SKU / Produk Pre-Order & Jumlah Unit (Qty)',
              questionItem: { question: { required: true, textQuestion: { paragraph: true } } },
            },
            location: { index: 1 },
          },
        },
        {
          createItem: {
            item: {
              title: 'Pilih Cabang Pengambilan / Pengiriman Terdekat',
              questionItem: {
                question: {
                  required: true,
                  choiceQuestion: {
                    type: 'RADIO',
                    options: branchOptions,
                  },
                },
              },
            },
            location: { index: 2 },
          },
        },
      ],
    }),
  });
  if (!updateRes.ok) {
    throw new Error(`Google Form dibuat, tetapi gagal mengisi daftar pertanyaan (${updateRes.status}).`);
  }

  return {
    formId: form.formId,
    responderUri: form.responderUri,
    title: form.info?.title || title,
  };
}

export async function fetchGoogleFormResponses(
  accessToken: string,
  formId: string
): Promise<FormResponseSummary[]> {
  const safeFormId = encodeURIComponent(formId.trim());
  const res = await fetch(
    `https://forms.googleapis.com/v1/forms/${safeFormId}/responses`,
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) {
    throw new Error(`Gagal membaca respons Google Form (${res.status}).`);
  }
  const data = await res.json();
  return (data.responses ?? []).map(
    (r: {
      responseId: string;
      lastSubmittedTime: string;
      answers?: Record<string, { textAnswers?: { answers?: Array<{ value: string }> } }>;
    }) => ({
      responseId: r.responseId,
      lastSubmittedTime: r.lastSubmittedTime,
      answers: Object.entries(r.answers ?? {}).map(([qId, ans]) => ({
        questionId: qId,
        value: ans.textAnswers?.answers?.map((a) => a.value).join(', ') || '-',
      })),
    })
  );
}
