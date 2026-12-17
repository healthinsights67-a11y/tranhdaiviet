import { z } from 'zod';
import { db, collection, getDocs, firebaseConfig, auth } from '../lib/firebase';

export interface CollectionDefinition {
  name: string;
  sheetName: string;
  label: string;
}

/**
 * Danh sách toàn bộ các collection Firestore trong hệ thống Tranh Đại Việt.
 */
export const DATABASE_COLLECTIONS: readonly CollectionDefinition[] = [
  { name: 'customers', sheetName: 'Khach_hang', label: 'Khách hàng' },
  { name: 'quotations', sheetName: 'Bao_gia', label: 'Báo giá' },
  { name: 'tasks', sheetName: 'Cong_viec', label: 'Công việc & Tiến độ' },
  { name: 'orders', sheetName: 'Don_hang', label: 'Đơn hàng' },
  { name: 'financial_transactions', sheetName: 'Thu_chi', label: 'Quản lý Thu Chi' },
  { name: 'materialConfigs', sheetName: 'Kho_gao_khung', label: 'Gạo, Khung & Vật tư' },
  { name: 'accessoryConfigs', sheetName: 'Kho_phu_kien', label: 'Phụ kiện & Hộp quà' },
  { name: 'inventoryTransactions', sheetName: 'Nhap_xuat_kho', label: 'Giao dịch Kho' },
  { name: 'product_library', sheetName: 'Mau_bao_gia', label: 'Thư viện mẫu báo giá' },
  { name: 'productTemplates', sheetName: 'Mau_san_pham', label: 'Mẫu sản phẩm' },
  { name: 'suppliers', sheetName: 'Nha_cung_cap', label: 'Nhà cung cấp' },
  { name: 'supplier_transactions', sheetName: 'Cong_no_NCC', label: 'Công nợ NCC' },
  { name: 'members', sheetName: 'Nhan_su', label: 'Nhân sự' },
  { name: 'users', sheetName: 'Tai_khoan', label: 'Tài khoản hệ thống' },
  { name: 'measurement_schedules', sheetName: 'Lich_do_dac', label: 'Lịch đo đạc' },
  { name: 'installation_schedules', sheetName: 'Lich_giao_tranh', label: 'Lịch đóng khung & Giao' },
  { name: 'sales_routes', sheetName: 'Tuyen_sale', label: 'Tuyến bán hàng' },
  { name: 'media_folders', sheetName: 'Thu_muc_media', label: 'Thư mục Media' },
  { name: 'media_library', sheetName: 'Thu_vien_anh', label: 'Thư viện ảnh' },
  { name: 'product_document_folders', sheetName: 'Thu_muc_tai_lieu', label: 'Thư mục tài liệu' },
  { name: 'product_documents', sheetName: 'Tai_lieu_SP', label: 'Tài liệu sản phẩm' },
  { name: 'ecoplast_lessons', sheetName: 'Kien_thuc_tranh', label: 'Kiến thức Tranh Gạo' },
  { name: 'ecoplast_user_progress', sheetName: 'Tien_do_hoc', label: 'Tiến độ học tập' },
  { name: 'settings', sheetName: 'Cai_dat', label: 'Cài đặt hệ thống' },
  { name: 'configs', sheetName: 'Cau_hinh_API', label: 'Cấu hình API & Bot' },
  { name: 'notifications', sheetName: 'Thong_bao', label: 'Thông báo' },
  { name: 'audit_logs', sheetName: 'Nhat_ky', label: 'Nhật ký hệ thống' },
  { name: 'webhook_logs', sheetName: 'Webhook_logs', label: 'Log Webhook & Bot' },
  { name: 'trash', sheetName: 'Thung_rac', label: 'Thùng rác' },
] as const;

export const ExportFormatSchema = z.enum(['json', 'excel']);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;

export interface DatabaseExportProgress {
  completed: number;
  total: number;
  currentLabel: string;
}

export interface DatabaseExportResult {
  format: ExportFormat;
  fileName: string;
  totalCollections: number;
  nonEmptyCollections: number;
  totalDocuments: number;
  failedCollections: string[];
}

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

interface FirestoreTimestampLike {
  toDate?: () => Date;
  seconds?: number;
  nanoseconds?: number;
}

function isFirestoreTimestampLike(value: unknown): value is FirestoreTimestampLike {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as FirestoreTimestampLike;
  return (
    typeof candidate.toDate === 'function' ||
    (typeof candidate.seconds === 'number' && typeof candidate.nanoseconds === 'number')
  );
}

/**
 * Chuẩn hóa đệ quy dữ liệu Firestore (Timestamp, Date, mảng, object lồng nhau) sang JSON an toàn.
 */
function normalizeFirestoreValue(value: unknown): JsonValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (isFirestoreTimestampLike(value)) {
    if (typeof value.toDate === 'function') {
      try {
        return value.toDate().toISOString();
      } catch {
        return null;
      }
    }
    if (typeof value.seconds === 'number') {
      return new Date(value.seconds * 1000).toISOString();
    }
  }
  if (Array.isArray(value)) {
    return value.map(item => normalizeFirestoreValue(item));
  }
  if (typeof value === 'object') {
    const result: { [key: string]: JsonValue } = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val !== undefined) {
        result[key] = normalizeFirestoreValue(val);
      }
    }
    return result;
  }
  return String(value);
}

function toExcelCellValue(value: JsonValue): string | number | boolean {
  if (value === null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  // Giới hạn ký tự tối đa trong 1 ô Excel là 32,767
  if (text.length > 32000) {
    return `${text.slice(0, 32000)}...(đã rút gọn)`;
  }
  return text;
}

function buildTimestampSuffix(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}_${hh}${min}`;
}

interface SnapshotBundle {
  collectionsData: Record<string, Record<string, JsonValue>[]>;
  totalDocuments: number;
  nonEmptyCollections: number;
  failedCollections: string[];
}

async function fetchAllCollections(
  onProgress?: (progress: DatabaseExportProgress) => void
): Promise<SnapshotBundle> {
  const total = DATABASE_COLLECTIONS.length;
  let completed = 0;
  let totalDocuments = 0;
  let nonEmptyCollections = 0;
  const failedCollections: string[] = [];
  const collectionsData: Record<string, Record<string, JsonValue>[]> = {};

  for (const colDef of DATABASE_COLLECTIONS) {
    onProgress?.({
      completed,
      total,
      currentLabel: colDef.label,
    });

    try {
      const snapshot = await getDocs(collection(db, colDef.name));
      const docs: Record<string, JsonValue>[] = snapshot.docs.map(docSnap => {
        const normalized = normalizeFirestoreValue(docSnap.data());
        const docObj =
          normalized && typeof normalized === 'object' && !Array.isArray(normalized)
            ? normalized
            : { value: normalized };
        return {
          id: docSnap.id,
          ...docObj,
        };
      });

      collectionsData[colDef.name] = docs;
      totalDocuments += docs.length;
      if (docs.length > 0) {
        nonEmptyCollections += 1;
      }
    } catch (error) {
      console.warn(`Không thể đọc collection "${colDef.name}":`, error);
      failedCollections.push(colDef.name);
      collectionsData[colDef.name] = [];
    }

    completed += 1;
    onProgress?.({
      completed,
      total,
      currentLabel: colDef.label,
    });
  }

  return {
    collectionsData,
    totalDocuments,
    nonEmptyCollections,
    failedCollections,
  };
}

/**
 * Xuất toàn bộ dữ liệu Firestore về máy theo định dạng JSON (sao lưu gốc) hoặc Excel nhiều sheet.
 */
export async function exportFullDatabase(
  format: ExportFormat,
  onProgress?: (progress: DatabaseExportProgress) => void
): Promise<DatabaseExportResult> {
  const parsedFormat = ExportFormatSchema.parse(format);
  const bundle = await fetchAllCollections(onProgress);
  const suffix = buildTimestampSuffix();
  const { saveAs } = await import('file-saver');

  if (parsedFormat === 'json') {
    const payload = {
      exportedAt: new Date().toISOString(),
      exportedBy: auth.currentUser?.email || 'unknown',
      projectId: firebaseConfig.projectId,
      firestoreDatabaseId: firebaseConfig.firestoreDatabaseId || '(default)',
      totalCollections: DATABASE_COLLECTIONS.length,
      nonEmptyCollections: bundle.nonEmptyCollections,
      totalDocuments: bundle.totalDocuments,
      failedCollections: bundle.failedCollections,
      collections: bundle.collectionsData,
    };

    const fileName = `Backup_Database_TranhDaiViet_${suffix}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    saveAs(blob, fileName);

    return {
      format: parsedFormat,
      fileName,
      totalCollections: DATABASE_COLLECTIONS.length,
      nonEmptyCollections: bundle.nonEmptyCollections,
      totalDocuments: bundle.totalDocuments,
      failedCollections: bundle.failedCollections,
    };
  }

  // Xuất Excel (.xlsx) nhiều sheet bằng dynamic import để tối ưu kích thước bundle ban đầu
  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();

  // Sheet đầu tiên: Tổng quan Database
  const summaryRows = DATABASE_COLLECTIONS.map((colDef, index) => {
    const docs = bundle.collectionsData[colDef.name] || [];
    const failed = bundle.failedCollections.includes(colDef.name);
    return {
      STT: index + 1,
      'Tên bảng (Collection)': colDef.name,
      'Mô tả': colDef.label,
      'Tên Sheet': docs.length > 0 ? colDef.sheetName : '(Trống)',
      'Số bản ghi': docs.length,
      'Trạng thái': failed ? 'Lỗi quyền truy cập' : docs.length > 0 ? 'Đã xuất' : 'Không có dữ liệu',
    };
  });

  const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
  summarySheet['!cols'] = [
    { wch: 6 },
    { wch: 28 },
    { wch: 28 },
    { wch: 22 },
    { wch: 14 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(workbook, summarySheet, 'Tong_Quan_DB');

  // Mỗi collection có dữ liệu là 1 sheet riêng
  for (const colDef of DATABASE_COLLECTIONS) {
    const docs = bundle.collectionsData[colDef.name] || [];
    if (docs.length === 0) continue;

    // Gom tất cả key có xuất hiện trong các bản ghi để đảm bảo cột đầy đủ
    const orderedKeys: string[] = ['id'];
    const keySet = new Set<string>(['id']);
    for (const docItem of docs) {
      for (const k of Object.keys(docItem)) {
        if (!keySet.has(k)) {
          keySet.add(k);
          orderedKeys.push(k);
        }
      }
    }

    const rows = docs.map(docItem => {
      const flatRow: Record<string, string | number | boolean> = {};
      for (const k of orderedKeys) {
        flatRow[k] = toExcelCellValue(docItem[k] ?? null);
      }
      return flatRow;
    });

    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet['!cols'] = orderedKeys.map(k => ({
      wch: k === 'id' ? 24 : 20,
    }));
    const safeSheetName = colDef.sheetName.slice(0, 31);
    XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName);
  }

  const fileName = `Database_TranhDaiViet_${suffix}.xlsx`;
  const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([excelBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  saveAs(blob, fileName);

  return {
    format: parsedFormat,
    fileName,
    totalCollections: DATABASE_COLLECTIONS.length,
    nonEmptyCollections: bundle.nonEmptyCollections,
    totalDocuments: bundle.totalDocuments,
    failedCollections: bundle.failedCollections,
  };
}
