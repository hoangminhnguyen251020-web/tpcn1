export type ModuleKey =
  | 'schedule'
  | 'plans'
  | 'barcode'
  | 'rbac'
  | 'attendance'
  | 'returns'
  | 'promotions'
  | 'expiry'
  | 'training'
  | 'feedback'
  | 'staff'
  | 'warehouse';

export type PermissionLevel = 'none' | 'view' | 'edit' | 'manage';

export type PermissionsMap = Record<ModuleKey, PermissionLevel>;

export type UserRole = 'admin' | 'manager' | 'staff' | 'pending';

export type ShiftType =
  | 'ca_sang'
  | 'hanh_chinh'
  | 'ca_chieu'
  | 'do'
  | 'al'
  | 'ph'
  | 'nb'
  | 'parttime_1700'
  | 'parttime_1730'
  | 'parttime_1800'
  | 'ca_toi'
  | 'ca_thuc_te';

export const ACTIVE_SHIFT_TYPES: ShiftType[] = [
  'ca_sang',
  'hanh_chinh',
  'ca_chieu',
  'do',
  'al',
  'ph',
  'nb',
  'parttime_1700',
  'parttime_1730',
  'parttime_1800',
];

export const SUPER_ADMIN_EMAIL = 'hoangminhnguyen251020@gmail.com';

export const TPCN_CATEGORIES = [
  'Bánh kẹo & Đồ ăn vặt',
  'Đồ uống & Nước giải khát',
  'Sữa & Chế phẩm từ sữa',
  'Gia vị & Nước chấm',
  'Mì, Miến & Thực phẩm ăn liền',
  'Đồ hộp & Thực phẩm chế biến sẵn',
  'Dầu ăn & Ngũ cốc',
  'Cà phê, Trà & Đồ uống pha chế',
  'Khác',
] as const;

export const DEPARTMENTS = [
  'Vận hành & Giám sát',
  'Kho & Mã vạch',
  'Bán hàng & Trưng bày TPCN',
  'Kiểm soát chất lượng (QC)',
  'Thu mua & Nhà cung cấp',
  'Marketing & Khuyến mãi',
] as const;

export const SHIFT_META: Record<
  ShiftType,
  { label: string; startTime: string; endTime: string; short: string; isOffDay?: boolean }
> = {
  ca_sang: { label: 'Ca sáng', startTime: '07:00', endTime: '15:00', short: 'Sáng' },
  hanh_chinh: { label: 'Ca hành chính', startTime: '08:00', endTime: '16:00', short: 'HC' },
  ca_chieu: { label: 'Ca chiều', startTime: '14:30', endTime: '22:30', short: 'Chiều' },
  do: {
    label: 'Ngày hàng tuần (DO)',
    startTime: '00:00',
    endTime: '00:00',
    short: 'DO',
    isOffDay: true,
  },
  al: {
    label: 'Nghỉ phép (AL)',
    startTime: '00:00',
    endTime: '00:00',
    short: 'AL',
    isOffDay: true,
  },
  ph: {
    label: 'Ngày nghỉ lễ (PH)',
    startTime: '00:00',
    endTime: '00:00',
    short: 'PH',
    isOffDay: true,
  },
  nb: {
    label: 'Ngày nghỉ bù (NB)',
    startTime: '00:00',
    endTime: '00:00',
    short: 'NB',
    isOffDay: true,
  },
  parttime_1700: {
    label: 'Ca Parttime (17:00 - 22:30)',
    startTime: '17:00',
    endTime: '22:30',
    short: 'PT 17:00',
  },
  parttime_1730: {
    label: 'Ca Parttime (17:30 - 22:30)',
    startTime: '17:30',
    endTime: '22:30',
    short: 'PT 17:30',
  },
  parttime_1800: {
    label: 'Ca Parttime (18:00 - 22:30)',
    startTime: '18:00',
    endTime: '22:30',
    short: 'PT 18:00',
  },
  ca_toi: { label: 'Ca tối', startTime: '17:30', endTime: '21:30', short: 'Tối' },
  ca_thuc_te: {
    label: 'Ca thực tế (linh hoạt)',
    startTime: '00:00',
    endTime: '00:00',
    short: 'Thực tế',
  },
};

export const MODULE_DEFINITIONS: {
  key: ModuleKey;
  label: string;
  shortLabel: string;
  description: string;
}[] = [
  {
    key: 'schedule',
    label: 'Lịch làm việc',
    shortLabel: 'Lịch làm việc',
    description: 'Đăng ký ca, tổng hợp và phân công lịch làm việc chính thức',
  },
  {
    key: 'plans',
    label: 'Kế hoạch vận hành',
    shortLabel: 'Kế hoạch',
    description: 'Thiết lập kế hoạch, tiến độ hoàn thành và báo cáo hiệu quả',
  },
  {
    key: 'barcode',
    label: 'Quét & Xuất mã vạch',
    shortLabel: 'Mã vạch',
    description: 'Quét mã vạch sản phẩm và xuất mã vạch từng lô thành file',
  },
  {
    key: 'attendance',
    label: 'Theo dõi chấm công',
    shortLabel: 'Chấm công',
    description: 'Chấm công từ lịch làm việc và báo cáo ngày/tuần/tháng',
  },
  {
    key: 'returns',
    label: 'Đổi trả hàng hoá',
    shortLabel: 'Đổi trả',
    description: 'Theo dõi đổi trả NCC, chính sách chi tiết và tình trạng xử lý',
  },
  {
    key: 'promotions',
    label: 'Chương trình khuyến mãi',
    shortLabel: 'Khuyến mãi',
    description: 'Theo dõi mã hàng, SL đề xuất/thực tế, tỷ lệ %, giá KM',
  },
  {
    key: 'expiry',
    label: 'Hạn sử dụng hàng hoá',
    shortLabel: 'Hạn sử dụng',
    description: 'Trích xuất Excel, phân nhóm ngành hàng, cảnh báo cận date',
  },
  {
    key: 'training',
    label: 'Đào tạo nhân sự',
    shortLabel: 'Đào tạo SOP',
    description: 'Lập quy trình ngành hàng và theo dõi nhân sự hoàn thành',
  },
  {
    key: 'feedback',
    label: 'Ý kiến khách hàng',
    shortLabel: 'Ý kiến KH',
    description: 'Nộp tối thiểu 2 ý kiến khách hàng (sản phẩm/dịch vụ), đính kèm ảnh; Quản lý xem nội dung & xuất Excel',
  },
  {
    key: 'warehouse',
    label: 'Kho dữ liệu',
    shortLabel: 'Kho dữ liệu',
    description: 'Danh mục hàng hoá (giá bán, mã vạch) và chính sách đổi trả nhà cung cấp',
  },
  {
    key: 'staff',
    label: 'Quản lý nhân sự',
    shortLabel: 'Nhân sự',
    description: 'Quản lý thông tin cá nhân và hồ sơ toàn bộ nhân sự trong hệ thống',
  },
  {
    key: 'rbac',
    label: 'Phân quyền & Tài khoản',
    shortLabel: 'Phân quyền',
    description: 'Quản lý tài khoản email và ma trận phân quyền từng chức năng',
  },
];

export const PERMISSION_LEVEL_LABELS: Record<PermissionLevel, string> = {
  none: 'Không truy cập',
  view: 'Chỉ xem / Thao tác cá nhân',
  edit: 'Chỉnh sửa & Nhập liệu',
  manage: 'Quản lý & Phê duyệt',
};

export function createFullPermissions(level: PermissionLevel): PermissionsMap {
  return {
    schedule: level,
    plans: level,
    barcode: level,
    rbac: level,
    attendance: level,
    returns: level,
    promotions: level,
    expiry: level,
    training: level,
    feedback: level,
    staff: level,
    warehouse: level,
  };
}

export function getDefaultRolePermissions(role: Exclude<UserRole, 'pending'>): PermissionsMap {
  if (role === 'admin') {
    return createFullPermissions('manage');
  }
  if (role === 'manager') {
    return {
      schedule: 'manage',
      plans: 'manage',
      barcode: 'manage',
      rbac: 'view',
      attendance: 'manage',
      returns: 'manage',
      promotions: 'manage',
      expiry: 'manage',
      training: 'manage',
      feedback: 'manage',
      staff: 'manage',
      warehouse: 'manage',
    };
  }
  return {
    schedule: 'view',
    plans: 'view',
    barcode: 'edit',
    rbac: 'none',
    attendance: 'view',
    returns: 'edit',
    promotions: 'view',
    expiry: 'view',
    training: 'view',
    feedback: 'view',
    staff: 'view',
    warehouse: 'edit',
  };
}

export type StaffGender = 'male' | 'female' | 'other' | '';
export type EmploymentType = 'fulltime' | 'parttime' | 'probation' | 'seasonal' | '';
export type WorkStatus = 'working' | 'on_leave' | 'resigned' | '';

export const GENDER_LABELS: Record<Exclude<StaffGender, ''>, string> = {
  male: 'Nam',
  female: 'Nữ',
  other: 'Khác',
};

export const EMPLOYMENT_TYPE_LABELS: Record<Exclude<EmploymentType, ''>, string> = {
  fulltime: 'Toàn thời gian (Fulltime)',
  parttime: 'Bán thời gian (Parttime)',
  probation: 'Thử việc',
  seasonal: 'Thời vụ / Hỗ trợ',
};

export const WORK_STATUS_LABELS: Record<Exclude<WorkStatus, ''>, string> = {
  working: 'Đang làm việc',
  on_leave: 'Tạm nghỉ / Nghỉ phép',
  resigned: 'Đã nghỉ việc',
};

export interface UserAccount {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  department: string;
  position: string;
  role: UserRole;
  isActive: boolean;
  permissions: PermissionsMap;
  adminUids: string[];
  phoneNumber?: string;
  avatarUrl?: string;
  syncEmail?: string;
  employeeCode?: string;
  birthDate?: string;
  gender?: StaffGender;
  address?: string;
  idNumber?: string;
  joinDate?: string;
  employmentType?: EmploymentType;
  workStatus?: WorkStatus;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  hrNotes?: string;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface EmailInvite {
  id: string;
  email: string;
  displayName: string;
  department: string;
  position: string;
  role: Exclude<UserRole, 'pending'>;
  isActive: boolean;
  permissions: PermissionsMap;
  adminUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StaffMember {
  id: string;
  uid: string;
  displayName: string;
  department: string;
  position: string;
  role: Exclude<UserRole, 'pending'>;
  isActive: boolean;
  memberUids: string[];
  avatarUrl?: string;
  employeeCode?: string;
  employmentType?: EmploymentType;
  joinDate?: string;
  workStatus?: WorkStatus;
  createdBy: string;
}

export interface WorkspaceMeta {
  id: string;
  memberUids: string[];
  adminUids: string[];
  rootAdminEmail?: string;
  updatedBy: string;
}

export type StaffSortMode =
  | 'custom'
  | 'name_asc'
  | 'name_desc'
  | 'position_asc'
  | 'shifts_desc';

export interface ScheduleMatrixConfig {
  id: string;
  sortMode: StaffSortMode;
  customOrder: string[];
  hiddenUids: string[];
  memberUids: string[];
  createdBy: string;
  updatedBy: string;
  updatedByName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ShiftRegistration {
  id: string;
  staffUid: string;
  staffName: string;
  department: string;
  date: string;
  shiftType: ShiftType;
  note: string;
  status: 'pending' | 'approved' | 'rejected';
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface WorkSchedule {
  id: string;
  staffUid: string;
  staffName: string;
  department: string;
  date: string;
  shiftType: ShiftType;
  startTime: string;
  endTime: string;
  isPublished: boolean;
  sourceRegId: string;
  note: string;
  isTrucDam?: boolean;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AttendanceLog {
  id: string;
  scheduleId: string;
  staffUid: string;
  staffName: string;
  department: string;
  date: string;
  shiftType: ShiftType;
  scheduledStart: string;
  scheduledEnd: string;
  checkInTime: string;
  checkOutTime: string;
  workedMinutes: number;
  status: 'checked_in' | 'on_time' | 'late' | 'early_leave' | 'completed' | 'absent';
  note: string;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OperationalPlan {
  id: string;
  title: string;
  category: string;
  department: string;
  assigneeUid: string;
  assigneeName: string;
  startDate: string;
  dueDate: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  progress: number;
  status: 'draft' | 'in_progress' | 'completed' | 'overdue' | 'cancelled';
  kpiTarget: string;
  kpiActual: string;
  milestones: string[];
  notes: string;
  memberUids: string[];
  createdBy: string;
}

export interface BarcodeBatch {
  id: string;
  batchCode: string;
  productCode: string;
  barcode: string;
  barcodeFormat: 'CODE128' | 'EAN13';
  productName: string;
  category: string;
  unit: string;
  quantity: number;
  mfgDate: string;
  expDate: string;
  supplierName: string;
  scanCount: number;
  notes: string;
  memberUids: string[];
  createdBy: string;
}

export interface ReturnCase {
  id: string;
  staffUid: string;
  staffName: string;
  supplierName: string;
  productContent: string;
  returnPolicyDetail: string;
  status: 'pending' | 'supplier_processing' | 'collected' | 'completed' | 'rejected';
  reportDate: string;
  processingTime?: string;
  notes: string;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ReturnUpdateNotice {
  id: string;
  updatedByUid: string;
  updatedByName: string;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PromotionItem {
  id: string;
  stt?: number;
  assigneeUid?: string;
  assigneeName?: string;
  campaignName: string;
  startDate: string;
  endDate: string;
  productCode: string;
  barcode: string;
  productName: string;
  unit: string;
  expiryDate?: string;
  proposedQty: number;
  actualQty: number;
  discountPercent: number;
  sellingPrice: number;
  promoPrice: number;
  notes: string;
  isParallelPromo?: boolean;
  status: 'active' | 'completed' | 'paused';
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExpiryItem {
  id: string;
  stt?: number;
  systemSupplierName?: string;
  productCode: string;
  barcode: string;
  productName: string;
  category: string;
  batchCode: string;
  unit: string;
  quantity: number;
  mfgDate?: string;
  expiryDate: string;
  supplierName: string;
  returnPolicy?: string;
  returnStatus: 'none' | 'pending_return' | 'returning' | 'returned' | 'disposed';
  notes: string;
  assigneeName?: string;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TrainingSop {
  id: string;
  title: string;
  category: string;
  targetRole: string;
  summary: string;
  steps: string[];
  keyNotes: string;
  referenceUrl: string;
  acknowledgedUids: string[];
  isPublished: boolean;
  memberUids: string[];
  createdBy: string;
}

export type CustomerFeedbackCategory = 'product' | 'service';

export interface CustomerFeedbackTracker {
  id: string;
  staffUid: string;
  staffName: string;
  department: string;
  position: string;
  submittedDate: string;
  submittedCount: number;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CustomerFeedback {
  id: string;
  trackerId: string;
  staffUid: string;
  staffName: string;
  department: string;
  position: string;
  submittedDate: string;
  slotIndex: number;
  category: CustomerFeedbackCategory;
  productName: string;
  content: string;
  imageDataUrl: string;
  status: 'new' | 'reviewed';
  managerNote: string;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CatalogProduct {
  id: string;
  stt: number;
  productCode: string;
  barcode: string;
  productName: string;
  unit: string;
  sellingPrice: number;
  supplierName: string;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SupplierReturnPolicy {
  id: string;
  stt: number;
  category: string;
  supplierName: string;
  systemSupplierName: string;
  productName: string;
  returnPolicy: string;
  memberUids: string[];
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}
