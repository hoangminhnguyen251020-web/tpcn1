import type {
  EmploymentType,
  PermissionsMap,
  ShiftType,
  StaffGender,
  StaffSortMode,
  UserRole,
  WorkStatus,
} from './index';

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface WorkspaceMetaRow {
  id: string;
  member_uids: string[];
  admin_uids: string[];
  root_admin_email: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserAccountRow {
  id: string;
  uid: string;
  email: string;
  display_name: string;
  department: string;
  position: string;
  role: UserRole;
  is_active: boolean;
  permissions: PermissionsMap;
  admin_uids: string[];
  phone_number: string;
  avatar_url: string;
  sync_email: string;
  employee_code: string;
  birth_date: string;
  gender: StaffGender;
  address: string;
  id_number: string;
  join_date: string;
  employment_type: EmploymentType;
  work_status: WorkStatus;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  hr_notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminMarkerRow {
  uid: string;
  granted_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailInviteRow {
  id: string;
  email: string;
  display_name: string;
  department: string;
  position: string;
  role: Exclude<UserRole, 'pending'>;
  is_active: boolean;
  permissions: PermissionsMap;
  admin_uids: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface StaffDirectoryRow {
  id: string;
  uid: string;
  display_name: string;
  department: string;
  position: string;
  role: Exclude<UserRole, 'pending'>;
  is_active: boolean;
  member_uids: string[];
  avatar_url: string;
  employee_code: string;
  employment_type: EmploymentType;
  join_date: string;
  work_status: WorkStatus;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ShiftRegistrationRow {
  id: string;
  staff_uid: string;
  staff_name: string;
  department: string;
  date: string;
  shift_type: Exclude<ShiftType, 'ca_thuc_te'>;
  note: string;
  status: 'pending' | 'approved' | 'rejected';
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkScheduleRow {
  id: string;
  staff_uid: string;
  staff_name: string;
  department: string;
  date: string;
  shift_type: Exclude<ShiftType, 'ca_thuc_te'>;
  start_time: string;
  end_time: string;
  is_published: boolean;
  source_reg_id: string;
  note: string;
  is_truc_dam: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduleConfigRow {
  id: string;
  sort_mode: StaffSortMode;
  custom_order: string[];
  hidden_uids: string[];
  created_by: string | null;
  updated_by: string | null;
  updated_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface AttendanceLogRow {
  id: string;
  schedule_id: string;
  staff_uid: string;
  staff_name: string;
  department: string;
  date: string;
  shift_type: ShiftType;
  scheduled_start: string;
  scheduled_end: string;
  check_in_time: string;
  check_out_time: string;
  worked_minutes: number;
  status: 'checked_in' | 'on_time' | 'late' | 'early_leave' | 'completed' | 'absent';
  note: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface OperationalPlanRow {
  id: string;
  title: string;
  category: string;
  department: string;
  assignee_uid: string;
  assignee_name: string;
  start_date: string;
  due_date: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  progress: number;
  status: 'draft' | 'in_progress' | 'completed' | 'overdue' | 'cancelled';
  kpi_target: string;
  kpi_actual: string;
  milestones: string[];
  notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface BarcodeBatchRow {
  id: string;
  batch_code: string;
  product_code: string;
  barcode: string;
  barcode_format: 'CODE128' | 'EAN13';
  product_name: string;
  category: string;
  unit: string;
  quantity: number;
  mfg_date: string;
  exp_date: string;
  supplier_name: string;
  scan_count: number;
  notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReturnCaseRow {
  id: string;
  staff_uid: string;
  staff_name: string;
  supplier_name: string;
  product_content: string;
  return_policy_detail: string;
  status: 'pending' | 'supplier_processing' | 'collected' | 'completed' | 'rejected';
  report_date: string;
  processing_time: string;
  notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReturnUpdateNoticeRow {
  id: string;
  updated_by_uid: string;
  updated_by_name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PromotionRow {
  id: string;
  stt: number;
  assignee_uid: string;
  assignee_name: string;
  campaign_name: string;
  start_date: string;
  end_date: string;
  product_code: string;
  barcode: string;
  product_name: string;
  unit: string;
  expiry_date: string;
  proposed_qty: number;
  actual_qty: number;
  discount_percent: number;
  selling_price: number;
  promo_price: number;
  notes: string;
  is_parallel_promo: boolean;
  status: 'active' | 'completed' | 'paused';
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExpiryItemRow {
  id: string;
  stt: number;
  system_supplier_name: string;
  product_code: string;
  barcode: string;
  product_name: string;
  category: string;
  batch_code: string;
  unit: string;
  quantity: number;
  mfg_date: string;
  expiry_date: string;
  supplier_name: string;
  return_policy: string;
  return_status: 'none' | 'pending_return' | 'returning' | 'returned' | 'disposed';
  notes: string;
  assignee_name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TrainingSopRow {
  id: string;
  title: string;
  category: string;
  target_role: string;
  summary: string;
  steps: string[];
  key_notes: string;
  reference_url: string;
  acknowledged_uids: string[];
  is_published: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerFeedbackTrackerRow {
  id: string;
  staff_uid: string;
  staff_name: string;
  department: string;
  position: string;
  submitted_date: string;
  submitted_count: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerFeedbackRow {
  id: string;
  tracker_id: string;
  staff_uid: string;
  staff_name: string;
  department: string;
  position: string;
  submitted_date: string;
  slot_index: number;
  category: 'product' | 'service';
  product_name: string;
  content: string;
  image_data_url: string;
  status: 'new' | 'reviewed';
  manager_note: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CatalogProductRow {
  id: string;
  stt: number;
  product_code: string;
  barcode: string;
  product_name: string;
  unit: string;
  selling_price: number;
  supplier_name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupplierPolicyRow {
  id: string;
  stt: number;
  category: string;
  supplier_name: string;
  system_supplier_name: string;
  product_name: string;
  return_policy: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

type TableDef<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

export interface SupabaseDatabase {
  public: {
    Tables: {
      workspace_meta: TableDef<WorkspaceMetaRow>;
      user_accounts: TableDef<UserAccountRow>;
      admins: TableDef<AdminMarkerRow>;
      email_invites: TableDef<EmailInviteRow>;
      staff_directory: TableDef<StaffDirectoryRow>;
      shift_registrations: TableDef<ShiftRegistrationRow>;
      work_schedules: TableDef<WorkScheduleRow>;
      schedule_configs: TableDef<ScheduleConfigRow>;
      attendance_logs: TableDef<AttendanceLogRow>;
      operational_plans: TableDef<OperationalPlanRow>;
      barcode_batches: TableDef<BarcodeBatchRow>;
      return_cases: TableDef<ReturnCaseRow>;
      return_update_notices: TableDef<ReturnUpdateNoticeRow>;
      promotions: TableDef<PromotionRow>;
      expiry_items: TableDef<ExpiryItemRow>;
      training_sops: TableDef<TrainingSopRow>;
      customer_feedback_trackers: TableDef<CustomerFeedbackTrackerRow>;
      customer_feedbacks: TableDef<CustomerFeedbackRow>;
      catalog_products: TableDef<CatalogProductRow>;
      supplier_policies: TableDef<SupplierPolicyRow>;
    };
    Views: Record<string, never>;
    Functions: {
      sync_current_user_account: {
        Args: Record<string, never>;
        Returns: Json;
      };
      acknowledge_training_sop: {
        Args: { p_sop_id: string };
        Returns: boolean;
      };
      is_active_member: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      is_workspace_admin: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      has_module_perm: {
        Args: { p_module: string; p_min_level: string };
        Returns: boolean;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
