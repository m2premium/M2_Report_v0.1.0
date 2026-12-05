import { Bell, Check } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { WorkflowNotificationRecord } from '../../shared/types/tenant.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

export function WorkflowNotificationStrip({
  refreshTrigger = 0,
}: {
  refreshTrigger?: number;
}) {
  const { apiClient, activeOrganizationId } = usePlatform();
  const [items, setItems] = useState<WorkflowNotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const loadNotifications = useCallback(async () => {
    if (!activeOrganizationId) {
      setItems([]);
      setUnreadCount(0);
      return;
    }
    try {
      const res = await apiClient.get<{
        items: WorkflowNotificationRecord[];
        unreadCount: number;
      }>('/org/notifications?unreadOnly=true&limit=4');
      setItems(res.data.items);
      setUnreadCount(res.data.unreadCount);
    } catch {
      // Notification strip stays unobtrusive if unavailable
    }
  }, [apiClient, activeOrganizationId]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications, refreshTrigger]);

  const handleMarkRead = async (id: string) => {
    try {
      await apiClient.post(`/org/notifications/${id}/read`, {});
      setItems((prev) => prev.filter((item) => item.id !== id));
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch {
      // Ignore transient read error
    }
  };

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
          <Bell className="w-4 h-4 text-blue-700" aria-hidden="true" />
          <span>Workflow Updates ({unreadCount} unread)</span>
        </div>
      </div>
      <div className="space-y-2">
        {items.map((n) => (
          <div
            key={n.id}
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2"
          >
            <div className="min-w-0">
              <span className="font-semibold text-slate-900">{n.title}: </span>
              <span className="text-slate-700">{n.message}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleMarkRead(n.id)}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 self-start sm:self-center"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              Mark read
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
