import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, Download, Eye, EyeOff, KeyRound, Plus, RefreshCw, Search, Share2, ShieldAlert, X } from 'lucide-react';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type { AttendanceSessionRecord } from '../../shared/types/attendanceGps.ts';
import type {
  AccountStatus,
  OrgUsersDashboardSummary,
  Organization,
  OrganizationMemberRecord,
  OrganizationMemberRole,
  PersonnelProfileBundle,
  PlatformUserStatistics,
  UserSummaryRecord,
} from '../../shared/types/tenant.ts';
import { getRoleDisplayLabel } from '../config/navigation.ts';
import { PendingRegistrationsSection } from '../components/PendingRegistrationsSection.tsx';
import { StaffRegistrationLinksSection } from '../components/StaffRegistrationLinksSection.tsx';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

export default function UsersView() {
  const { apiClient, effectiveRole, activeOrganizationId, activeMembership, principal } =
    usePlatform();

  const isSuperAdmin = effectiveRole === 'super_admin';

  const [summary, setSummary] = useState<OrgUsersDashboardSummary | null>(null);
  const [membersPage, setMembersPage] =
    useState<PaginatedResult<OrganizationMemberRecord> | null>(null);
  const [platformStats, setPlatformStats] =
    useState<PlatformUserStatistics | null>(null);
  const [platformUsers, setPlatformUsers] =
    useState<PaginatedResult<UserSummaryRecord> | null>(null);

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newLoginId, setNewLoginId] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newCredentialMode, setNewCredentialMode] = useState<
    'activation_invite' | 'emergency_direct' | 'temp_password' | 'manual_password'
  >('emergency_direct');
  const [generatingUid, setGeneratingUid] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newRole, setNewRole] = useState<OrganizationMemberRole>('org_user');
  const [issuedCredentialBanner, setIssuedCredentialBanner] = useState<{
    label: string;
    assignedUid: string | null;
    loginId?: string | null;
    temporaryPassword: string | null;
    emergencyPassword?: string | null;
    rawInviteToken: string | null;
    requiresEmailConfig: boolean;
    notificationError: string | null;
  } | null>(null);

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editLoginId, setEditLoginId] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editAssignedUid, setEditAssignedUid] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<OrganizationMemberRole>('org_user');
  const [editNewPassword, setEditNewPassword] = useState('');
  const [editShowPassword, setEditShowPassword] = useState(false);
  const [editUseTempPassword, setEditUseTempPassword] = useState(false);
  const [editModalMember, setEditModalMember] =
    useState<OrganizationMemberRecord | null>(null);
  const [editModalNotice, setEditModalNotice] = useState<string | null>(null);
  const [editModalError, setEditModalError] = useState<string | null>(null);
  const [editSavedPassword, setEditSavedPassword] = useState<string | null>(null);

  const [orgResetUserId, setOrgResetUserId] = useState<string | null>(null);
  const [orgResetPassword, setOrgResetPassword] = useState('');
  const [orgResetUseTemp, setOrgResetUseTemp] = useState(true);

  // Staff Profile & Attendance Inspector
  const [inspectingMember, setInspectingMember] =
    useState<OrganizationMemberRecord | null>(null);
  const [inspectedProfile, setInspectedProfile] =
    useState<PersonnelProfileBundle | null>(null);
  const [inspectedAttendance, setInspectedAttendance] = useState<
    readonly AttendanceSessionRecord[]
  >([]);
  const [inspectLoading, setInspectLoading] = useState(false);

  // Super Admin Team Admin Provisioning & Platform Password Reset
  const [adminOrgs, setAdminOrgs] = useState<readonly Organization[]>([]);
  const [showTeamAdminForm, setShowTeamAdminForm] = useState(false);
  const [teamAdminOrgId, setTeamAdminOrgId] = useState('');
  const [teamAdminLoginId, setTeamAdminLoginId] = useState('');
  const [teamAdminEmail, setTeamAdminEmail] = useState('');
  const [teamAdminName, setTeamAdminName] = useState('');
  const [teamAdminPassword, setTeamAdminPassword] = useState('');
  const [teamAdminCredentialMode, setTeamAdminCredentialMode] = useState<
    'activation_invite' | 'temp_password' | 'manual_password'
  >('activation_invite');
  const [teamAdminPrimary, setTeamAdminPrimary] = useState(true);
  const [platformResetUserId, setPlatformResetUserId] = useState<string | null>(null);
  const [platformResetPassword, setPlatformResetPassword] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (isSuperAdmin) {
        const [statsRes, rolesRes, orgsRes] = await Promise.all([
          apiClient.get<PlatformUserStatistics>('/admin/users/stats'),
          apiClient.get<{ users: PaginatedResult<UserSummaryRecord> }>(
            `/admin/roles?page=${page}&limit=12`,
          ),
          apiClient
            .get<PaginatedResult<Organization>>('/organizations?limit=50')
            .catch(() => null),
        ]);
        setPlatformStats(statsRes.data);
        setPlatformUsers(rolesRes.data.users);
        if (orgsRes) {
          setAdminOrgs(orgsRes.data.items);
          setTeamAdminOrgId(
            (prev) =>
              prev ||
              activeOrganizationId ||
              orgsRes.data.items[0]?.id ||
              '',
          );
        }
      }

      if (activeOrganizationId) {
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', '12');
        if (search.trim()) params.set('q', search.trim());
        if (roleFilter) params.set('role', roleFilter);
        if (statusFilter) params.set('status', statusFilter);

        const [sumRes, listRes] = await Promise.all([
          apiClient.get<OrgUsersDashboardSummary>('/org/users/summary'),
          apiClient.get<PaginatedResult<OrganizationMemberRecord>>(
            `/org/users?${params.toString()}`,
          ),
        ]);
        setSummary(sumRes.data);
        setMembersPage(listRes.data);
      } else {
        setSummary(null);
        setMembersPage(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load users.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    apiClient,
    isSuperAdmin,
    activeOrganizationId,
    page,
    search,
    roleFilter,
    statusFilter,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const generateStrongEmergencyPassword = useCallback(() => {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnpqrstuvwxyz';
    const digits = '23456789';
    const symbols = '@#$%&*!';
    const all = upper + lower + digits + symbols;
    const pick = (charset: string, byte: number) => charset[byte % charset.length];
    const bytes = new Uint8Array(24);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    const chars = [
      pick(upper, bytes[0]),
      pick(lower, bytes[1]),
      pick(digits, bytes[2]),
      pick(symbols, bytes[3]),
    ];
    for (let i = 4; i < 12; i += 1) {
      chars.push(pick(all, bytes[i]));
    }
    // Fisher-Yates shuffle using separate random bytes
    for (let i = chars.length - 1; i > 0; i -= 1) {
      const j = bytes[12 + (i % 12)] % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const generated = chars.join('');
    setNewPassword(generated);
    setShowNewPassword(true);
    return generated;
  }, []);

  const downloadEmergencySlip = useCallback(
    (payload: {
      displayName: string;
      uid: string;
      password: string;
    }) => {
      const orgName = activeMembership?.organizationName ?? 'M2 Report Organization';
      const orgIdLabel =
        activeMembership?.organizationUid ??
        activeMembership?.organizationCode ??
        activeOrganizationId ??
        '';
      const safeUid = payload.uid.replace(/[^a-zA-Z0-9._-]/g, '_');
      const lines = [
        'M2 REPORT — USER LOGIN DETAILS',
        '==============================',
        `Organization: ${orgName}${orgIdLabel ? ` (${orgIdLabel})` : ''}`,
        `Name:         ${payload.displayName}`,
        `Username:     ${payload.uid}`,
        `Password:     ${payload.password}`,
        `Login URL:    ${typeof window !== 'undefined' ? `${window.location.origin}/login` : ''}`,
        `Issued At:    ${new Date().toISOString()}`,
        '',
        'IMPORTANT:',
        '- This account is active immediately (no activation link or email required).',
        '- Sign in using the Username and Password above.',
        '- Store this slip securely and do not share it publicly.',
      ];
      const blob = new Blob([lines.join('\n')], {
        type: 'text/plain;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `M2-Login-${safeUid}.txt`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBanner('Login slip downloaded.');
    },
    [activeMembership, activeOrganizationId],
  );

  const handleGenerateUniqueId = useCallback(
    async (mode: 'emergency' | 'sequential' = 'emergency') => {
      if (!activeOrganizationId) return;
      setGeneratingUid(true);
      setError(null);
      try {
        const res = await apiClient.get<{
          uid: string;
          orgPrefix: string;
          mode: 'sequential' | 'emergency';
        }>(`/org/users/generate-uid?mode=${mode}`);
        setNewLoginId(res.data.uid);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to generate a Unique ID.',
        );
      } finally {
        setGeneratingUid(false);
      }
    },
    [activeOrganizationId, apiClient],
  );

  const buildGeneratedLoginText = useCallback(
    (payload: { name: string; username: string; password: string }) => {
      const loginUrl =
        typeof window !== 'undefined' ? `${window.location.origin}/login` : '';
      return [
        'M2 Report Login Details',
        `Name: ${payload.name}`,
        `Username: ${payload.username}`,
        `Password: ${payload.password}`,
        ...(loginUrl ? [`Login URL: ${loginUrl}`] : []),
      ].join('\n');
    },
    [],
  );

  const handleShareText = useCallback(
    async (title: string, text: string, successLabel: string) => {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({ title, text });
          setBanner(successLabel);
          return;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            return;
          }
        }
      }
      try {
        await navigator.clipboard.writeText(text);
        setBanner('Sharing is not supported on this device — login details copied to clipboard instead.');
      } catch {
        setError('Unable to share or copy automatically. Please copy the details manually.');
      }
    },
    [],
  );

  const handleOpenCreateUser = useCallback(() => {
    setShowAddForm((prev) => {
      const next = !prev;
      if (next) {
        setNewCredentialMode('emergency_direct');
        setNewRole('org_user');
        setNewDisplayName('');
        setNewEmail('');
        setNewPassword('');
        setShowNewPassword(true);
        setError(null);
        setIssuedCredentialBanner(null);
        void handleGenerateUniqueId('emergency');
      }
      return next;
    });
  }, [handleGenerateUniqueId]);

  const handleOpenEmergencyGenerator = useCallback(() => {
    setShowAddForm(true);
    setNewCredentialMode('emergency_direct');
    setNewRole('org_user');
    setError(null);
    setIssuedCredentialBanner(null);
    generateStrongEmergencyPassword();
    void handleGenerateUniqueId('emergency');
  }, [generateStrongEmergencyPassword, handleGenerateUniqueId]);

  useEffect(() => {
    if (!activeOrganizationId || !summary?.seatPolicy.canAddUsers) return;
    try {
      const flag = window.sessionStorage.getItem('m2_open_emergency_generator');
      if (flag === '1') {
        window.sessionStorage.removeItem('m2_open_emergency_generator');
        handleOpenEmergencyGenerator();
      }
    } catch {
      // ignore storage errors
    }
  }, [activeOrganizationId, summary?.seatPolicy.canAddUsers, handleOpenEmergencyGenerator]);

  const handleCreateUser = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setIssuedCredentialBanner(null);

    const isEmergencyMode = newCredentialMode === 'emergency_direct';
    if (isEmergencyMode) {
      if (!newDisplayName.trim() || newDisplayName.trim().length < 2) {
        setError('Please enter the user name (at least 2 characters).');
        return;
      }
      if (!newLoginId.trim() || newLoginId.trim().length < 3) {
        setError('Username is still generating. Please wait or click Regenerate.');
        return;
      }
      const pwdErrors: string[] = [];
      if (newPassword.length < 10) pwdErrors.push('at least 10 characters');
      if (!/[A-Z]/.test(newPassword)) pwdErrors.push('an uppercase letter');
      if (!/[a-z]/.test(newPassword)) pwdErrors.push('a lowercase letter');
      if (!/[0-9]/.test(newPassword)) pwdErrors.push('a number');
      if (pwdErrors.length > 0) {
        setError(`Password must include ${pwdErrors.join(', ')}.`);
        return;
      }
    } else if (newCredentialMode === 'activation_invite') {
      if (!newEmail.trim() || !newEmail.includes('@')) {
        setError('A valid email address is required to send an activation link.');
        return;
      }
    } else if (!newLoginId.trim() && !newEmail.trim()) {
      setError('Please enter a Username or email address.');
      return;
    }

    const submittedPassword =
      isEmergencyMode || newCredentialMode === 'manual_password'
        ? newPassword
        : null;

    setSubmitting(true);
    try {
      const created = await apiClient.post<
        OrganizationMemberRecord & {
          temporaryPassword?: string;
          rawInviteToken?: string;
          notification?: {
            status?: string;
            errorMessage?: string | null;
            requiresConfiguration?: boolean;
          };
        }
      >('/org/users', {
        loginId: newLoginId.trim() || null,
        email: isEmergencyMode ? null : (newEmail.trim() || null),
        displayName: newDisplayName.trim() || null,
        password:
          newCredentialMode === 'manual_password' || isEmergencyMode
            ? newPassword
            : null,
        issueTemporaryPassword: newCredentialMode === 'temp_password',
        sendActivationInvite: newCredentialMode === 'activation_invite',
        emergencyCredentials: isEmergencyMode,
        memberRole: isSuperAdmin ? newRole : 'org_user',
      });
      if (
        created.data.temporaryPassword ||
        created.data.rawInviteToken ||
        submittedPassword
      ) {
        setIssuedCredentialBanner({
          label:
            created.data.displayName ||
            created.data.assignedUid ||
            created.data.loginId ||
            created.data.email,
          assignedUid: created.data.assignedUid ?? null,
          loginId: created.data.loginId ?? null,
          temporaryPassword: created.data.temporaryPassword ?? null,
          emergencyPassword: submittedPassword,
          rawInviteToken: created.data.rawInviteToken ?? null,
          requiresEmailConfig:
            !isEmergencyMode &&
            Boolean(
              created.data.notification?.requiresConfiguration ||
                created.data.notification?.status === 'FAILED',
            ),
          notificationError: isEmergencyMode
            ? null
            : (created.data.notification?.errorMessage ?? null),
        });
      }
      setBanner(
        isEmergencyMode
          ? `User created! Copy or share the Name, Username, and Password below.`
          : newCredentialMode === 'activation_invite'
            ? `Created pending account ${created.data.assignedUid ?? created.data.email} with activation link.`
            : `Added ${created.data.assignedUid ?? created.data.loginId ?? created.data.email} to organization.`,
      );
      setNewLoginId('');
      setNewEmail('');
      setNewDisplayName('');
      setNewPassword('');
      setShowNewPassword(false);
      setNewRole('org_user');
      setShowAddForm(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add user.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateTeamAdmin = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBanner(null);
    setIssuedCredentialBanner(null);
    if (!teamAdminOrgId) {
      setError('Select an organization for the Team Admin.');
      return;
    }
    if (
      teamAdminCredentialMode === 'activation_invite' &&
      (!teamAdminEmail.trim() || !teamAdminEmail.includes('@'))
    ) {
      setError(
        'A valid email address is required to send a Team Admin activation link.',
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiClient.post<{
        member: OrganizationMemberRecord;
        temporaryPassword?: string;
        rawInviteToken?: string;
        notification?: {
          status?: string;
          errorMessage?: string | null;
          requiresConfiguration?: boolean;
        };
      }>('/admin/team-admins', {
        organizationId: Number(teamAdminOrgId),
        loginId: teamAdminLoginId.trim() || null,
        email: teamAdminEmail.trim() || null,
        displayName: teamAdminName.trim() || null,
        password:
          teamAdminCredentialMode === 'manual_password'
            ? teamAdminPassword
            : null,
        issueTemporaryPassword: teamAdminCredentialMode === 'temp_password',
        sendActivationInvite: teamAdminCredentialMode === 'activation_invite',
        makePrimaryAdmin: teamAdminPrimary,
      });
      if (res.data.temporaryPassword || res.data.rawInviteToken) {
        setIssuedCredentialBanner({
          label: res.data.member.loginId || res.data.member.email,
          assignedUid: res.data.member.assignedUid ?? null,
          temporaryPassword: res.data.temporaryPassword ?? null,
          rawInviteToken: res.data.rawInviteToken ?? null,
          requiresEmailConfig: Boolean(
            res.data.notification?.requiresConfiguration ||
              res.data.notification?.status === 'FAILED',
          ),
          notificationError: res.data.notification?.errorMessage ?? null,
        });
      }
      setBanner(
        teamAdminCredentialMode === 'activation_invite'
          ? `Created pending Team Admin ${res.data.member.assignedUid ?? res.data.member.email} with activation link.`
          : `Created Team Admin ${res.data.member.assignedUid ?? res.data.member.loginId ?? res.data.member.email}.`,
      );
      setTeamAdminLoginId('');
      setTeamAdminEmail('');
      setTeamAdminName('');
      setTeamAdminPassword('');
      setShowTeamAdminForm(false);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to create Team Admin.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleMemberStatusChange = async (
    userId: string,
    membershipStatus: 'active' | 'suspended' | 'deactivated',
  ) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const updated = await apiClient.patch<OrganizationMemberRecord>(
        `/org/users/${userId}`,
        { membershipStatus },
      );
      setBanner(
        `Updated ${updated.data.loginId || updated.data.email} status to ${updated.data.membershipStatus}.`,
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update user status.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const buildLoginDetailsCopyText = (payload: {
    displayName: string;
    assignedUid: string | null;
    loginId: string | null;
    email: string;
    memberRole?: OrganizationMemberRole;
    password?: string | null;
  }) => {
    const orgName = activeMembership?.organizationName ?? 'M2 Report Organization';
    const loginUrl =
      typeof window !== 'undefined' ? `${window.location.origin}/login` : '';
    const isStandardUser = (payload.memberRole ?? 'org_user') === 'org_user';
    return [
      'M2 REPORT — USER LOGIN DETAILS',
      `Organization: ${orgName}`,
      `Name:         ${payload.displayName}`,
      ...(payload.assignedUid ? [`Login UID:    ${payload.assignedUid}`] : []),
      ...(payload.loginId ? [`Login ID:     ${payload.loginId}`] : []),
      `Email:        ${payload.email}`,
      ...(isStandardUser
        ? ['Sign in with: Login UID or Login ID (email sign-in is disabled for User accounts)']
        : []),
      ...(payload.password
        ? [`Password:     ${payload.password}`]
        : ['Password:     (Existing password unchanged — reset anytime in Users)']),
      ...(loginUrl ? [`Login URL:    ${loginUrl}`] : []),
    ].join('\n');
  };

  const handleCopyMemberLoginDetails = async (
    member: OrganizationMemberRecord,
    overridePassword?: string | null,
  ) => {
    const text = buildLoginDetailsCopyText({
      displayName: member.displayName || member.loginId || member.email,
      assignedUid: member.assignedUid ?? null,
      loginId: member.loginId ?? null,
      email: member.email,
      memberRole: member.memberRole,
      password: overridePassword ?? null,
    });
    try {
      await navigator.clipboard.writeText(text);
      setBanner(
        `Copied login details for ${member.displayName || member.assignedUid || member.loginId || member.email}.`,
      );
      if (editModalMember?.userId === member.userId) {
        setEditModalError(null);
        setEditModalNotice(
          overridePassword
            ? 'Login details and saved password copied to clipboard.'
            : 'Login details copied to clipboard (existing password unchanged).',
        );
      }
    } catch {
      const msg = 'Unable to access clipboard. Please copy the details manually.';
      setError(msg);
      if (editModalMember?.userId === member.userId) {
        setEditModalError(msg);
      }
    }
  };

  const openEditLoginModal = (member: OrganizationMemberRecord) => {
    setError(null);
    setEditModalError(null);
    setEditModalNotice(null);
    setEditSavedPassword(null);
    setEditModalMember(member);
    setEditDisplayName(member.displayName ?? '');
    setEditLoginId(member.loginId ?? '');
    setEditEmail(member.email ?? '');
    setEditAssignedUid(member.assignedUid ?? '');
    setEditRole(member.memberRole);
    setEditNewPassword('');
    setEditShowPassword(false);
    setEditUseTempPassword(false);
  };

  const generateEditModalPassword = () => {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnpqrstuvwxyz';
    const digits = '23456789';
    const symbols = '@#$%&*!';
    const all = upper + lower + digits + symbols;
    const pick = (charset: string, byte: number) =>
      charset[byte % charset.length];
    const bytes = new Uint8Array(24);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    const chars = [
      pick(upper, bytes[0]),
      pick(lower, bytes[1]),
      pick(digits, bytes[2]),
      pick(symbols, bytes[3]),
    ];
    for (let i = 4; i < 12; i += 1) {
      chars.push(pick(all, bytes[i]));
    }
    for (let i = chars.length - 1; i > 0; i -= 1) {
      const j = bytes[12 + (i % 12)] % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    setEditNewPassword(chars.join(''));
    setEditSavedPassword(null);
    setEditUseTempPassword(false);
    setEditShowPassword(true);
    setEditModalError(null);
    setEditModalNotice('Generated strong password. Click Save Login Details to apply before copying.');
  };

  const handleSaveEditModal = async (e: FormEvent) => {
    e.preventDefault();
    if (!editModalMember) return;
    setError(null);
    setBanner(null);
    setEditModalError(null);
    setEditModalNotice(null);

    const trimmedEmail = editEmail.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      const msg = 'Please enter a valid login email address.';
      setEditModalError(msg);
      return;
    }
    const wantsCustomPassword = !editUseTempPassword && editNewPassword.length > 0;
    if (wantsCustomPassword) {
      const strengthErrors: string[] = [];
      if (editNewPassword.length < 10) {
        strengthErrors.push('at least 10 characters');
      }
      if (!/[A-Z]/.test(editNewPassword)) {
        strengthErrors.push('an uppercase letter');
      }
      if (!/[a-z]/.test(editNewPassword)) {
        strengthErrors.push('a lowercase letter');
      }
      if (!/[0-9]/.test(editNewPassword)) {
        strengthErrors.push('a number');
      }
      if (strengthErrors.length > 0) {
        setEditModalError(
          `New password must include ${strengthErrors.join(', ')}.`,
        );
        return;
      }
    }

    setSubmitting(true);
    try {
      const updated = await apiClient.patch<OrganizationMemberRecord>(
        `/org/users/${editModalMember.userId}`,
        {
          displayName: editDisplayName.trim() || null,
          loginId: editLoginId.trim() || null,
          email: trimmedEmail,
          assignedUid: editAssignedUid.trim().toUpperCase() || null,
          memberRole: isSuperAdmin ? editRole : undefined,
        },
      );

      let appliedPassword: string | null = null;

      if (editUseTempPassword || wantsCustomPassword) {
        const resetRes = await apiClient.post<{ temporaryPassword?: string }>(
          `/org/users/${editModalMember.userId}/password-reset`,
          {
            newPassword: editUseTempPassword ? null : editNewPassword,
            issueTemporaryPassword: editUseTempPassword,
          },
        );
        appliedPassword = resetRes.data.temporaryPassword ?? (editUseTempPassword ? null : editNewPassword);
        setEditSavedPassword(appliedPassword);
        setIssuedCredentialBanner({
          label:
            updated.data.displayName ||
            updated.data.loginId ||
            updated.data.email,
          assignedUid: updated.data.assignedUid ?? null,
          temporaryPassword: editUseTempPassword ? appliedPassword : null,
          emergencyPassword: editUseTempPassword ? null : appliedPassword,
          rawInviteToken: null,
          requiresEmailConfig: false,
          notificationError: null,
        });
      }

      setEditModalMember(updated.data);
      setBanner(
        appliedPassword
          ? `Updated login details and password for ${updated.data.displayName || updated.data.email}.`
          : `Saved login details for ${updated.data.displayName || updated.data.email}.`,
      );
      setEditModalNotice(
        appliedPassword
          ? 'Saved! Click Copy Login Details below to copy the updated credentials.'
          : 'Saved! Updated login details are ready to copy.',
      );
      await loadData();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to update login details.';
      setEditModalError(msg);
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (userId: string) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const updated = await apiClient.patch<OrganizationMemberRecord>(
        `/org/users/${userId}`,
        {
          loginId: editLoginId.trim() || null,
          displayName: editDisplayName.trim() || null,
          memberRole: isSuperAdmin ? editRole : undefined,
        },
      );
      setBanner(`Saved changes for ${updated.data.loginId || updated.data.email}.`);
      setEditingMemberId(null);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update member details.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleOrgDirectPasswordReset = async (
    userId: string,
    label: string,
  ) => {
    setError(null);
    setBanner(null);
    setIssuedCredentialBanner(null);
    if (!orgResetUseTemp && orgResetPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiClient.post<{ temporaryPassword?: string }>(
        `/org/users/${userId}/password-reset`,
        {
          newPassword: orgResetUseTemp ? null : orgResetPassword,
          issueTemporaryPassword: orgResetUseTemp,
        },
      );
      if (res.data.temporaryPassword) {
        setIssuedCredentialBanner({
          label,
          assignedUid: null,
          temporaryPassword: res.data.temporaryPassword,
          rawInviteToken: null,
          requiresEmailConfig: false,
          notificationError: null,
        });
      }
      setBanner(`Password updated and active sessions cleared for ${label}.`);
      setOrgResetUserId(null);
      setOrgResetPassword('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reset password.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePlatformDirectPasswordReset = async (
    userId: string,
    label: string,
  ) => {
    setError(null);
    setBanner(null);
    if (platformResetPassword.length < 10) {
      setError('New password must be at least 10 characters.');
      return;
    }
    setSubmitting(true);
    try {
      await apiClient.post(`/admin/users/${userId}/reset-password`, {
        newPassword: platformResetPassword,
      });
      setBanner(`Password reset for ${label}.`);
      setPlatformResetUserId(null);
      setPlatformResetPassword('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reset account password.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePlatformStatusChange = async (
    userId: string,
    accountStatus: AccountStatus,
  ) => {
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const updated = await apiClient.patch<UserSummaryRecord>(
        `/admin/users/${userId}/status`,
        { accountStatus },
      );
      setBanner(
        `Account ${updated.data.loginId || updated.data.email} set to ${updated.data.accountStatus}.`,
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to update account status.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleInspectStaff = async (member: OrganizationMemberRecord) => {
    setInspectingMember(member);
    setInspectedProfile(null);
    setInspectedAttendance([]);
    setInspectLoading(true);
    try {
      const [profileRes, attRes] = await Promise.all([
        apiClient
          .get<PersonnelProfileBundle>(
            `/personnel/${encodeURIComponent(member.userId)}`,
          )
          .catch(() => null),
        apiClient
          .get<PaginatedResult<AttendanceSessionRecord>>(
            `/attendance-gps/history?filterUserId=${encodeURIComponent(member.userId)}&limit=8`,
          )
          .catch(() => null),
      ]);
      setInspectedProfile(profileRes ? profileRes.data : null);
      setInspectedAttendance(attRes ? attRes.data.items : []);
    } finally {
      setInspectLoading(false);
    }
  };

  if (loading && !membersPage && !platformStats) {
    return <LoadingState label="Loading users..." rows={4} />;
  }

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            {isSuperAdmin ? 'Users & Onboarding' : 'Staff Management & Onboarding'}
          </h1>
          <p className="mt-1 text-xs sm:text-sm">
            {isSuperAdmin
              ? 'Platform user oversight, registration requests, and organization accounts.'
              : 'Manage organization staff, registration links, approvals, statuses, and seat limits.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={() => setShowTeamAdminForm((prev) => !prev)}
              className="min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{showTeamAdminForm ? 'Close Team Admin Form' : 'Create Team Admin'}</span>
            </button>
          ) : null}

          {activeOrganizationId && summary?.seatPolicy.canAddUsers ? (
            <>
              <button
                type="button"
                onClick={handleOpenEmergencyGenerator}
                className="min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer border border-current/25"
              >
                <KeyRound className="w-4 h-4" aria-hidden="true" />
                <span>Auto-Generate All</span>
              </button>
              <button
                type="button"
                onClick={handleOpenCreateUser}
                className="min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>{showAddForm ? 'Close Form' : 'Create User'}</span>
              </button>
            </>
          ) : null}
        </div>
      </header>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}
      {issuedCredentialBanner ? (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-3">
            <p className="font-semibold text-blue-950 text-sm">
              {issuedCredentialBanner.rawInviteToken
                ? `Account Activation Link for ${issuedCredentialBanner.label}`
                : issuedCredentialBanner.emergencyPassword
                  ? `User Login Details — ${issuedCredentialBanner.label}`
                  : `One-Time Temporary Password for ${issuedCredentialBanner.label}`}
            </p>
            <button
              type="button"
              onClick={() => setIssuedCredentialBanner(null)}
              className="px-2.5 py-1 text-xs font-medium text-blue-900 bg-white border border-blue-200 rounded-md cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          {issuedCredentialBanner.emergencyPassword ? (() => {
            const issuedName = issuedCredentialBanner.label;
            const issuedUsername =
              issuedCredentialBanner.assignedUid ??
              issuedCredentialBanner.loginId ??
              issuedCredentialBanner.label;
            const issuedPassword = issuedCredentialBanner.emergencyPassword!;
            const shareText = buildGeneratedLoginText({
              name: issuedName,
              username: issuedUsername,
              password: issuedPassword,
            });
            return (
              <div className="bg-white border border-blue-100 rounded-lg p-3.5 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <span className="text-[11px] font-medium text-slate-500 block">
                      Name
                    </span>
                    <p className="font-semibold text-slate-900 select-all">
                      {issuedName}
                    </p>
                  </div>
                  <div>
                    <span className="text-[11px] font-medium text-slate-500 block">
                      Username
                    </span>
                    <p className="font-mono font-bold text-slate-900 select-all break-all">
                      {issuedUsername}
                    </p>
                  </div>
                  <div>
                    <span className="text-[11px] font-medium text-slate-500 block">
                      Password
                    </span>
                    <p className="font-mono font-bold text-slate-900 select-all break-all">
                      {issuedPassword}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(shareText).catch(() => undefined);
                      setBanner('Login details (Name, Username, Password) copied to clipboard.');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copy Details</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleShareText(
                        `M2 Report Login — ${issuedName}`,
                        shareText,
                        'Login details shared.',
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Share</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(issuedUsername).catch(() => undefined);
                      setBanner('Username copied to clipboard.');
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copy Username</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(issuedPassword).catch(() => undefined);
                      setBanner('Password copied to clipboard.');
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copy Password</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      downloadEmergencySlip({
                        displayName: issuedName,
                        uid: issuedUsername,
                        password: issuedPassword,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download (.txt)</span>
                  </button>
                </div>
                <p className="text-slate-600">
                  Account is active right away. Copy or share the Name, Username, and Password now — passwords are stored encrypted and cannot be read back later.
                </p>
              </div>
            );
          })() : null}
          {issuedCredentialBanner.temporaryPassword ? (
            <>
              <p className="font-mono font-bold bg-white border border-blue-100 rounded-lg p-2 text-slate-900 select-all">
                {issuedCredentialBanner.temporaryPassword}
              </p>
              <p className="text-blue-900">
                Requires password change on first login. Not stored in plaintext.
              </p>
            </>
          ) : null}
          {issuedCredentialBanner.rawInviteToken ? (
            <div className="bg-white border border-blue-100 rounded-lg p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700">
                  Single-use activation URL (no plaintext password generated):
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}/activate?token=${encodeURIComponent(issuedCredentialBanner.rawInviteToken!)}`;
                    void navigator.clipboard?.writeText(url).catch(() => undefined);
                    setBanner('Activation link copied to clipboard.');
                  }}
                  className="px-2.5 py-1 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100"
                >
                  Copy Activation URL
                </button>
              </div>
              <p className="font-mono text-[11px] break-all text-slate-800 select-all">
                {`${window.location.origin}/activate?token=${encodeURIComponent(issuedCredentialBanner.rawInviteToken)}`}
              </p>
            </div>
          ) : null}
          {issuedCredentialBanner.requiresEmailConfig ? (
            <p className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-amber-900 font-medium">
              Email provider configuration required:{' '}
              {issuedCredentialBanner.notificationError ??
                'Share the activation link above manually until email delivery is configured.'}
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? <ErrorState message={error} /> : null}

      {/* Super Admin Platform Statistics */}
      {isSuperAdmin && platformStats ? (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Total Users</p>
            <p className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {platformStats.totalUsers}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Users</p>
            <p className="mt-2 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
              {platformStats.activeUsers}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Pending Invites</p>
            <p className="mt-2 text-2xl font-bold text-amber-700 font-mono tabular-nums">
              {platformStats.pendingInvites}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">
              Suspended / Disabled
            </p>
            <p className="mt-2 text-2xl font-bold text-slate-700 font-mono tabular-nums">
              {platformStats.suspendedUsers + platformStats.disabledUsers}
            </p>
          </div>
        </section>
      ) : null}

      {/* Organization Admin KPI Summary */}
      {activeOrganizationId && summary ? (
        <>
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">Total Staff</p>
              <p className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {summary.totalUsers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">Active Staff</p>
              <p className="mt-1.5 text-2xl font-bold text-emerald-700 font-mono tabular-nums">
                {summary.activeUsers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">
                Suspended / Inactive
              </p>
              <p className="mt-1.5 text-2xl font-bold text-amber-700 font-mono tabular-nums">
                {(summary.suspendedUsers ?? 0) + (summary.deactivatedUsers ?? 0)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">
                Pending Registrations
              </p>
              <p className="mt-1.5 text-2xl font-bold text-blue-700 font-mono tabular-nums">
                {summary.pendingRegistrations ?? 0}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">
                Active Reg Links
              </p>
              <p className="mt-1.5 text-2xl font-bold text-blue-800 font-mono tabular-nums">
                {summary.activeRegistrationLinks ?? 0}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">
                Available Seats
              </p>
              <p className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {summary.availableSeats}
              </p>
            </div>
          </section>

          {!summary.seatPolicy.canAddUsers && summary.seatPolicy.blockReason ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-5 py-3.5 text-sm text-amber-900">
              {summary.seatPolicy.blockReason}
            </div>
          ) : null}
        </>
      ) : !isSuperAdmin ? (
        <EmptyState
          title="No organization selected"
          description="Select an organization workspace to manage users."
        />
      ) : null}

      {/* Super Admin: Provision Team Admin Form */}
      {isSuperAdmin && showTeamAdminForm ? (
        <form
          onSubmit={(e) => void handleCreateTeamAdmin(e)}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900">
            Create Team Admin
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="ta-org"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Organization
              </label>
              <select
                id="ta-org"
                required
                value={teamAdminOrgId}
                onChange={(e) => setTeamAdminOrgId(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                {adminOrgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="ta-login-id"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Login ID (optional — auto UID)
              </label>
              <input
                id="ta-login-id"
                type="text"
                value={teamAdminLoginId}
                onChange={(e) => setTeamAdminLoginId(e.target.value)}
                placeholder="Auto-generated if blank"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="ta-email"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Email
              </label>
              <input
                id="ta-email"
                type="email"
                value={teamAdminEmail}
                onChange={(e) => setTeamAdminEmail(e.target.value)}
                placeholder="admin@organization.com"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="ta-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Display name
              </label>
              <input
                id="ta-name"
                type="text"
                value={teamAdminName}
                onChange={(e) => setTeamAdminName(e.target.value)}
                placeholder="Full name"
                className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label
                htmlFor="ta-onboarding-mode"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Onboarding method
              </label>
              <select
                id="ta-onboarding-mode"
                value={teamAdminCredentialMode}
                onChange={(e) =>
                  setTeamAdminCredentialMode(
                    e.target.value as
                      | 'activation_invite'
                      | 'temp_password'
                      | 'manual_password',
                  )
                }
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="activation_invite">
                  Send Activation Link (Pending Activation)
                </option>
                <option value="temp_password">
                  Issue Temporary Password
                </option>
                <option value="manual_password">
                  Set Initial Password
                </option>
              </select>
            </div>
            {teamAdminCredentialMode === 'manual_password' ? (
              <div>
                <label
                  htmlFor="ta-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Initial password
                </label>
                <input
                  id="ta-password"
                  type="password"
                  required
                  value={teamAdminPassword}
                  onChange={(e) => setTeamAdminPassword(e.target.value)}
                  placeholder="Min 10 chars, upper, lower, digit"
                  className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
            ) : null}
            <div className="flex flex-col justify-end gap-1.5 pb-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={teamAdminPrimary}
                  onChange={(e) => setTeamAdminPrimary(e.target.checked)}
                />
                <span>Primary Team Admin</span>
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowTeamAdminForm(false)}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg"
            >
              {submitting ? 'Creating...' : 'Create Team Admin'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Create User Form */}
      {showAddForm && activeOrganizationId ? (
        <form
          onSubmit={(e) => void handleCreateUser(e)}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Create User
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                {newCredentialMode === 'emergency_direct'
                  ? 'Enter the user Name and Password. Username is auto-generated automatically — save to copy or share the login details.'
                  : 'Create an account with an activation link or temporary password.'}
              </p>
            </div>
            <div className="shrink-0">
              <label htmlFor="add-user-credential-mode" className="sr-only">
                Creation method
              </label>
              <select
                id="add-user-credential-mode"
                value={newCredentialMode}
                onChange={(e) => {
                  const nextMode = e.target.value as
                    | 'activation_invite'
                    | 'emergency_direct'
                    | 'temp_password'
                    | 'manual_password';
                  setNewCredentialMode(nextMode);
                  if (nextMode === 'emergency_direct') {
                    setShowNewPassword(true);
                    if (!newLoginId.trim()) {
                      void handleGenerateUniqueId('emergency');
                    }
                  }
                }}
                className="min-h-[38px] px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="emergency_direct">
                  Generated Login (Name, Username &amp; Password)
                </option>
                <option value="activation_invite">
                  Send Activation Link (Email)
                </option>
                <option value="temp_password">
                  Issue Temporary Password
                </option>
                <option value="manual_password">
                  Set Initial Password (with Email)
                </option>
              </select>
            </div>
          </div>

          {newCredentialMode === 'emergency_direct' ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="add-user-name"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Name
                </label>
                <input
                  id="add-user-name"
                  type="text"
                  required
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  placeholder="Enter full name"
                  className="w-full min-h-[42px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1 gap-2">
                  <label
                    htmlFor="add-user-login-id"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Username (auto-generated)
                  </label>
                  <button
                    type="button"
                    disabled={generatingUid}
                    onClick={() => void handleGenerateUniqueId('emergency')}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${generatingUid ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{generatingUid ? 'Generating...' : 'Regenerate'}</span>
                  </button>
                </div>
                <input
                  id="add-user-login-id"
                  type="text"
                  required
                  value={newLoginId}
                  onChange={(e) => setNewLoginId(e.target.value)}
                  placeholder={generatingUid ? 'Generating username...' : 'Auto-generated username'}
                  className="w-full min-h-[42px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1 gap-2">
                  <label
                    htmlFor="add-user-password"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={generateStrongEmergencyPassword}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md cursor-pointer"
                  >
                    <KeyRound className="w-3 h-3" aria-hidden="true" />
                    <span>Generate</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="add-user-password"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter password (min 10 chars)"
                    className="w-full min-h-[42px] pl-3 pr-10 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                  <button
                    type="button"
                    data-role-plain="true"
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    {showNewPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <div className="flex items-center justify-between mb-1 gap-2">
                  <label
                    htmlFor="add-user-login-id"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Username / Login ID
                  </label>
                  <button
                    type="button"
                    disabled={generatingUid}
                    onClick={() => void handleGenerateUniqueId('sequential')}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${generatingUid ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Generate</span>
                  </button>
                </div>
                <input
                  id="add-user-login-id"
                  type="text"
                  value={newLoginId}
                  onChange={(e) => setNewLoginId(e.target.value)}
                  placeholder="e.g. field.user.01"
                  className="w-full min-h-[40px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <div>
                <label
                  htmlFor="add-user-email"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Email
                </label>
                <input
                  id="add-user-email"
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="user@organization.com"
                  className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <div>
                <label
                  htmlFor="add-user-name"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Name
                </label>
                <input
                  id="add-user-name"
                  type="text"
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  placeholder="Full name"
                  className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              {newCredentialMode === 'manual_password' ? (
                <div>
                  <div className="flex items-center justify-between mb-1 gap-2">
                    <label
                      htmlFor="add-user-password"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={generateStrongEmergencyPassword}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" aria-hidden="true" />
                      <span>Generate</span>
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="add-user-password"
                      type={showNewPassword ? 'text' : 'password'}
                      required
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Min 10 chars, upper, lower, digit"
                      className="w-full min-h-[40px] pl-3 pr-10 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                    <button
                      type="button"
                      data-role-plain="true"
                      aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showNewPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              ) : null}
              {isSuperAdmin ? (
                <div>
                  <label
                    htmlFor="add-user-role"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Role
                  </label>
                  <select
                    id="add-user-role"
                    value={newRole}
                    onChange={(e) =>
                      setNewRole(e.target.value as OrganizationMemberRole)
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  >
                    <option value="org_user">User</option>
                    <option value="org_admin">Team Admin</option>
                  </select>
                </div>
              ) : null}
            </div>
          )}

          {newCredentialMode === 'emergency_direct' ? (
            <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                Password must be at least 10 characters with an uppercase letter, lowercase letter, and number. After saving, you can copy or share Name, Username, and Password.
              </span>
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || (newCredentialMode === 'emergency_direct' && generatingUid)}
              className="min-h-[40px] px-4 py-2 text-sm font-bold rounded-lg cursor-pointer disabled:opacity-60"
            >
              {submitting ? 'Saving...' : 'Save & Create User'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Organization Users Table */}
      {activeOrganizationId && membersPage ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search organization users"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by name, Login ID, or email"
                className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <select
              aria-label="Filter by role"
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              className="min-h-[40px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">All roles</option>
              <option value="org_admin">Team Admin</option>
              <option value="org_user">User</option>
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="min-h-[40px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="invited">Invited / Pending Activation</option>
              <option value="suspended">Suspended</option>
              <option value="deactivated">Deactivated</option>
            </select>
          </div>

          {membersPage.items.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No users match"
                description="Try clearing search filters or add a user."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Last Activity</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {membersPage.items.map((member) => {
                    const isSelf = principal?.userId === member.userId;
                    const isEditing = editingMemberId === member.userId;
                    const isResetting = orgResetUserId === member.userId;
                    const canManageMember =
                      isSuperAdmin || member.memberRole === 'org_user';
                    return (
                      <tr key={member.membershipId} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          {isEditing ? (
                            <div className="flex flex-col sm:flex-row gap-2">
                              <input
                                type="text"
                                aria-label="Edit display name"
                                value={editDisplayName}
                                placeholder="Display name"
                                onChange={(e) =>
                                  setEditDisplayName(e.target.value)
                                }
                                className="min-h-[34px] px-2 py-1 text-sm border border-slate-300 rounded-md"
                              />
                              <input
                                type="text"
                                aria-label="Edit Login ID"
                                value={editLoginId}
                                placeholder="Login ID"
                                onChange={(e) => setEditLoginId(e.target.value)}
                                className="min-h-[34px] px-2 py-1 text-sm border border-slate-300 rounded-md"
                              />
                            </div>
                          ) : (
                            <>
                              <p className="font-medium text-slate-900">
                                {member.displayName || member.loginId || member.email}
                                {member.assignedUid ? (
                                  <span className="ml-2 px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 border border-slate-200 rounded text-slate-700">
                                    {member.assignedUid}
                                  </span>
                                ) : null}
                              </p>
                              <p className="text-xs text-slate-500">
                                {member.loginId ? `ID: ${member.loginId} · ` : ''}
                                {member.email}
                              </p>
                            </>
                          )}
                          {isResetting ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <label className="inline-flex items-center gap-1 text-xs text-slate-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={orgResetUseTemp}
                                  onChange={(e) =>
                                    setOrgResetUseTemp(e.target.checked)
                                  }
                                />
                                <span>Temp pwd</span>
                              </label>
                              {!orgResetUseTemp ? (
                                <input
                                  type="password"
                                  aria-label={`New password for ${member.loginId || member.email}`}
                                  value={orgResetPassword}
                                  onChange={(e) => setOrgResetPassword(e.target.value)}
                                  placeholder="New password (min 10 chars)"
                                  className="min-h-[34px] px-2.5 py-1 text-xs border border-slate-300 rounded-md"
                                />
                              ) : null}
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() =>
                                  void handleOrgDirectPasswordReset(
                                    member.userId,
                                    member.loginId || member.email,
                                  )
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                              >
                                {orgResetUseTemp ? 'Issue Temp Password' : 'Save Password'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOrgResetUserId(null);
                                  setOrgResetPassword('');
                                }}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : null}
                          <details className="mt-1.5 text-xs text-slate-600">
                            <summary className="cursor-pointer text-blue-700 hover:underline select-none">
                              Details
                            </summary>
                            <div className="mt-1.5 space-y-1 pl-2 border-l-2 border-slate-200">
                              <p>
                                Account:{' '}
                                <span className="capitalize">
                                  {member.accountStatus}
                                </span>
                              </p>
                              <p className="font-mono tabular-nums">
                                Joined:{' '}
                                {new Date(member.joinedAt).toLocaleDateString()}
                              </p>
                              <p className="font-mono tabular-nums">
                                Last Login:{' '}
                                {member.lastLoginAt
                                  ? new Date(
                                      member.lastLoginAt,
                                    ).toLocaleString()
                                  : 'Never'}
                              </p>
                              <p>
                                Permissions:{' '}
                                {member.grantedPermissions?.length ?? 0} assigned
                              </p>
                            </div>
                          </details>
                        </td>

                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                          {isEditing ? (
                            <select
                              value={editRole}
                              disabled={
                                member.isPrimaryAdmin || isSelf || !isSuperAdmin
                              }
                              onChange={(e) =>
                                setEditRole(
                                  e.target.value as OrganizationMemberRole,
                                )
                              }
                              className="min-h-[34px] px-2 py-1 text-xs bg-white border border-slate-300 rounded-md"
                            >
                              <option value="org_user">User</option>
                              {isSuperAdmin ? (
                                <option value="org_admin">Team Admin</option>
                              ) : null}
                            </select>
                          ) : member.memberRole === 'org_admin' ? (
                            'Team Admin'
                          ) : (
                            'User'
                          )}
                        </td>

                        <td className="py-3 px-4 capitalize whitespace-nowrap">
                          <span
                            className={
                              member.membershipStatus === 'active'
                                ? 'text-emerald-700 font-medium'
                                : 'text-amber-700 font-medium'
                            }
                          >
                            {member.membershipStatus}
                          </span>
                        </td>

                        <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                          {member.lastActivityAt
                            ? new Date(member.lastActivityAt).toLocaleString()
                            : member.lastLoginAt
                              ? new Date(member.lastLoginAt).toLocaleString()
                              : 'No activity'}
                        </td>

                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            data-role-plain="true"
                            onClick={() => void handleInspectStaff(member)}
                            className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-blue-900 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Profile &amp; Attendance</span>
                          </button>
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() =>
                                  void handleSaveEdit(member.userId)
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingMemberId(null)}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md"
                              >
                                Cancel
                              </button>
                            </>
                          ) : canManageMember ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleCopyMemberLoginDetails(member)}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium rounded-md inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Copy Login</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditLoginModal(member)}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer"
                              >
                                Edit Login
                              </button>

                              {!member.isPrimaryAdmin && !isSelf ? (
                                member.membershipStatus === 'active' ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        void handleMemberStatusChange(
                                          member.userId,
                                          'suspended',
                                        )
                                      }
                                      className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-amber-800 border border-amber-200 rounded-md hover:bg-amber-50"
                                    >
                                      Suspend
                                    </button>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        void handleMemberStatusChange(
                                          member.userId,
                                          'deactivated',
                                        )
                                      }
                                      className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 rounded-md hover:bg-red-50"
                                    >
                                      Deactivate
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={() =>
                                      void handleMemberStatusChange(
                                        member.userId,
                                        'active',
                                      )
                                    }
                                    className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-emerald-700 border border-emerald-200 rounded-md hover:bg-emerald-50"
                                  >
                                    Activate
                                  </button>
                                )
                              ) : null}

                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => {
                                  setOrgResetUserId(member.userId);
                                  setOrgResetPassword('');
                                }}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50"
                              >
                                Reset Password
                              </button>
                            </>
                          ) : (
                            <span className="text-xs text-slate-400">
                              Protected
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Page {membersPage.page} of {membersPage.totalPages} (
              {membersPage.total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!membersPage.hasPreviousPage}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="min-h-[34px] px-3 py-1 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!membersPage.hasNextPage}
                onClick={() => setPage((p) => p + 1)}
                className="min-h-[34px] px-3 py-1 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {inspectingMember ? (
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold">
                Staff Profile &amp; Attendance History —{' '}
                {inspectingMember.displayName || inspectingMember.email}
              </h2>
              <p className="text-xs opacity-90 font-mono">
                {inspectingMember.assignedUid ?? inspectingMember.loginId ?? inspectingMember.email}
              </p>
            </div>
            <button
              type="button"
              data-role-plain="true"
              onClick={() => setInspectingMember(null)}
              aria-label="Close staff inspector"
              className="p-1.5 rounded-md bg-white/90 text-slate-900 hover:bg-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-4 text-xs">
            {inspectLoading ? (
              <p className="text-slate-500">Loading staff profile and attendance records...</p>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                  <div>
                    <p className="text-slate-500">Staff UID</p>
                    <p className="font-mono font-bold text-slate-900">
                      {inspectedProfile?.assignedUid ?? inspectingMember.assignedUid ?? 'Pending'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Email &amp; Phone</p>
                    <p className="font-medium text-slate-900 break-all">
                      {inspectedProfile?.email ?? inspectingMember.email}
                    </p>
                    <p className="text-slate-600">
                      {inspectedProfile?.primaryPhone || 'No phone on file'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Department / Role</p>
                    <p className="font-medium text-slate-900">
                      {inspectedProfile?.departmentTeam || 'General Operations'} ·{' '}
                      {inspectingMember.memberRole === 'org_admin' ? 'Org Admin' : 'Staff User'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Status</p>
                    <p className="font-semibold text-slate-900 capitalize">
                      {inspectingMember.membershipStatus} ({inspectingMember.accountStatus})
                    </p>
                  </div>
                </div>

                <div>
                  <h3 className="font-bold text-slate-900 mb-2">
                    Recent Attendance &amp; GPS Sessions ({inspectedAttendance.length})
                  </h3>
                  {inspectedAttendance.length === 0 ? (
                    <p className="text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                      No attendance clock-in records found for this staff member.
                    </p>
                  ) : (
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Ref</th>
                            <th className="py-2 px-3">Work LGA</th>
                            <th className="py-2 px-3">GPS Status</th>
                            <th className="py-2 px-3">Hours</th>
                            <th className="py-2 px-3">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {inspectedAttendance.map((att) => (
                            <tr key={att.id}>
                              <td className="py-2 px-3 font-mono whitespace-nowrap">
                                {att.workDate}
                              </td>
                              <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                                {att.attendanceRef}
                              </td>
                              <td className="py-2 px-3">{att.clockInLga}</td>
                              <td className="py-2 px-3 font-medium">
                                {att.clockInGpsStatus}
                              </td>
                              <td className="py-2 px-3 font-mono tabular-nums">
                                {(att.workedSeconds / 3600).toFixed(2)}h
                              </td>
                              <td className="py-2 px-3 font-semibold">
                                {att.status}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </section>
      ) : null}

      <StaffRegistrationLinksSection
        onBanner={(msg) => setBanner(msg)}
        onLinksChanged={() => {
          void loadData();
        }}
      />

      <PendingRegistrationsSection
        onMemberApproved={() => {
          void loadData();
        }}
        onBanner={(msg) => setBanner(msg)}
      />

      {/* Super Admin Global User Governance & Update Compatibility */}
      {isSuperAdmin && platformUsers ? (
        <section className="space-y-4">
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5">
              <h2 className="text-base font-bold">
                Platform User Accounts
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">User</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {platformUsers.items.map((u) => {
                    const isSelf = principal?.userId === u.id;
                    const isLockedSuper =
                      u.email.toLowerCase() === 'm2premium.bus@gmail.com';
                    const isResetting = platformResetUserId === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <p className="font-medium text-slate-900">
                            {u.displayName || u.loginId || u.email}
                            {u.assignedUid ? (
                              <span className="ml-2 px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 border border-slate-200 rounded text-slate-700">
                                {u.assignedUid}
                              </span>
                            ) : null}
                            {isLockedSuper ? (
                              <span className="ml-2 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide bg-blue-100 text-blue-900 border border-blue-200 rounded-full">
                                Locked Default
                              </span>
                            ) : null}
                          </p>
                          <p className="text-xs text-slate-500">
                            {u.loginId ? `ID: ${u.loginId} · ` : ''}
                            {u.email}
                          </p>
                          {isResetting ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <input
                                type="password"
                                aria-label={`New password for ${u.loginId || u.email}`}
                                value={platformResetPassword}
                                onChange={(e) =>
                                  setPlatformResetPassword(e.target.value)
                                }
                                placeholder="New password (min 10 chars)"
                                className="min-h-[34px] px-2.5 py-1 text-xs border border-slate-300 rounded-md"
                              />
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() =>
                                  void handlePlatformDirectPasswordReset(
                                    u.id,
                                    u.loginId || u.email,
                                  )
                                }
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                              >
                                Save Password
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPlatformResetUserId(null);
                                  setPlatformResetPassword('');
                                }}
                                className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                          {getRoleDisplayLabel(u.platformRole)}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-700">
                          {u.accountStatus}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          {!isSelf && !isLockedSuper ? (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => {
                                setPlatformResetUserId(u.id);
                                setPlatformResetPassword('');
                              }}
                              className="min-h-[34px] px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50"
                            >
                              Reset Password
                            </button>
                          ) : null}
                          <select
                            aria-label={`Account status for ${u.email}`}
                            value={u.accountStatus}
                            disabled={isSelf || isLockedSuper || submitting}
                            onChange={(e) =>
                              void handlePlatformStatusChange(
                                u.id,
                                e.target.value as AccountStatus,
                              )
                            }
                            className="min-h-[34px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-lg disabled:opacity-50"
                          >
                            <option value="active">Active</option>
                            {u.accountStatus === 'pending_activation' ? (
                              <option value="pending_activation" disabled>
                                Pending Activation
                              </option>
                            ) : null}
                            {u.accountStatus === 'invited' ? (
                              <option value="invited" disabled>
                                Invited
                              </option>
                            ) : null}
                            <option value="suspended">Suspended</option>
                            <option value="disabled">Disabled</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

        </section>
      ) : null}

      {/* Edit & Copy Login Details Modal (accessible anytime for Team Admin & Super Admin) */}
      {editModalMember ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit and Copy User Login Details"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="m2-gradient-section-header px-5 py-4 flex items-center justify-between gap-3 sticky top-0 z-10">
              <div className="min-w-0">
                <h2 className="text-base font-bold truncate">
                  Edit &amp; Copy Login Details
                </h2>
                <p className="text-xs opacity-90 truncate">
                  {editModalMember.displayName || editModalMember.email}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close edit login details modal"
                onClick={() => setEditModalMember(null)}
                className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveEditModal(e)}
              className="p-5 space-y-4"
            >
              {editModalError ? (
                <div
                  role="alert"
                  className="bg-red-50 border border-red-200 text-red-900 rounded-lg px-3.5 py-2.5 text-xs font-medium"
                >
                  {editModalError}
                </div>
              ) : null}
              {editModalNotice ? (
                <div
                  role="status"
                  className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-lg px-3.5 py-2.5 text-xs font-medium"
                >
                  {editModalNotice}
                </div>
              ) : null}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">
                    Display Name
                  </span>
                  <input
                    type="text"
                    value={editDisplayName}
                    onChange={(e) => setEditDisplayName(e.target.value)}
                    placeholder="Full name"
                    className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">
                    Login UID
                  </span>
                  <input
                    type="text"
                    value={editAssignedUid}
                    onChange={(e) => setEditAssignedUid(e.target.value)}
                    placeholder="e.g. M2-USR-001"
                    className="w-full min-h-[40px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">
                    Login ID
                  </span>
                  <input
                    type="text"
                    value={editLoginId}
                    onChange={(e) => setEditLoginId(e.target.value)}
                    placeholder="Optional username / ID"
                    className="w-full min-h-[40px] px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">
                    Login Email
                  </span>
                  <input
                    type="email"
                    required
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    placeholder="user@company.com"
                    className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </label>
              </div>

              {isSuperAdmin ? (
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">
                    Role
                  </span>
                  <select
                    value={editRole}
                    disabled={
                      editModalMember.isPrimaryAdmin ||
                      principal?.userId === editModalMember.userId
                    }
                    onChange={(e) =>
                      setEditRole(e.target.value as OrganizationMemberRole)
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  >
                    <option value="org_user">User</option>
                    <option value="org_admin">Team Admin</option>
                  </select>
                </label>
              ) : null}

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">
                    Update Password (Optional)
                  </span>
                  <button
                    type="button"
                    onClick={generateEditModalPassword}
                    className="min-h-[30px] px-2.5 py-1 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    <span>Generate</span>
                  </button>
                </div>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editUseTempPassword}
                    onChange={(e) => {
                      setEditUseTempPassword(e.target.checked);
                      setEditSavedPassword(null);
                    }}
                  />
                  <span>Issue temporary password (user changes on next login)</span>
                </label>

                {!editUseTempPassword ? (
                  <div className="relative">
                    <input
                      type={editShowPassword ? 'text' : 'password'}
                      value={editNewPassword}
                      onChange={(e) => {
                        setEditNewPassword(e.target.value);
                        setEditSavedPassword(null);
                      }}
                      placeholder="Leave blank to keep current password (min 10 chars)"
                      className="w-full min-h-[40px] pl-3 pr-10 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                    <button
                      type="button"
                      data-role-plain="true"
                      aria-label={editShowPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setEditShowPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-md text-slate-600 cursor-pointer"
                    >
                      {editShowPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                ) : null}

                <p className="text-[11px] text-slate-500 leading-snug">
                  Existing passwords are encrypted for security and cannot be read back. Leave blank to keep the current password, or set/generate a new one to copy and share.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        (editUseTempPassword || editNewPassword.length > 0) &&
                        !editSavedPassword
                      ) {
                        setEditModalError(
                          'Click "Save Login Details" first so the new password is active before copying.',
                        );
                        return;
                      }
                      void handleCopyMemberLoginDetails(
                        {
                          ...editModalMember,
                          displayName: editDisplayName.trim() || editModalMember.displayName,
                          assignedUid: editAssignedUid.trim().toUpperCase() || null,
                          loginId: editLoginId.trim() || null,
                          email: editEmail.trim().toLowerCase() || editModalMember.email,
                        },
                        editSavedPassword,
                      );
                    }}
                    className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-4 h-4" aria-hidden="true" />
                    <span>Copy Login Details</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        (editUseTempPassword || editNewPassword.length > 0) &&
                        !editSavedPassword
                      ) {
                        setEditModalError(
                          'Click "Save Login Details" first so the new password is active before sharing.',
                        );
                        return;
                      }
                      const shareText = buildLoginDetailsCopyText({
                        displayName:
                          editDisplayName.trim() ||
                          editModalMember.displayName ||
                          editModalMember.loginId ||
                          editModalMember.email,
                        assignedUid: editAssignedUid.trim().toUpperCase() || null,
                        loginId: editLoginId.trim() || null,
                        email: editEmail.trim().toLowerCase() || editModalMember.email,
                        memberRole: editModalMember.memberRole,
                        password: editSavedPassword,
                      });
                      void handleShareText(
                        `M2 Report Login — ${editDisplayName.trim() || editModalMember.email}`,
                        shareText,
                        'Login details shared.',
                      );
                    }}
                    className="min-h-[40px] px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Share2 className="w-4 h-4" aria-hidden="true" />
                    <span>Share</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditModalMember(null)}
                    className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="min-h-[40px] px-4 py-2 text-xs sm:text-sm font-bold rounded-xl cursor-pointer disabled:opacity-60"
                  >
                    {submitting ? 'Saving...' : 'Save Login Details'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
