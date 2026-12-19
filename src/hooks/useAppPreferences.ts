import { useCallback, useEffect, useRef, useState } from 'react';
import { AppLocale } from '../types';
import { soundManager } from '../utils/audio';
import { loadSavedLocale, saveLocale } from '../utils/i18n';
import { invokeTauriNativeNotification } from '../utils/nativeDriveEngine';
import { safeStorage } from '../utils/safeStorage';

export function useAppPreferences() {
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    const saved = safeStorage.getItem('disk_scanner_dark_mode');
    if (saved !== null) return saved === 'true';
    return true;
  });
  const [locale, setLocale] = useState<AppLocale>(() => loadSavedLocale());

  const handleChangeLocale = useCallback((nextLocale: AppLocale) => {
    setLocale(nextLocale);
    saveLocale(nextLocale);
  }, []);

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    safeStorage.setItem('disk_scanner_dark_mode', String(isDarkMode));
  }, [isDarkMode]);

  const handleToggleDarkMode = useCallback(() => setIsDarkMode(prev => !prev), []);

  const [isMuted, setIsMuted] = useState<boolean>(() => soundManager.getMuted());
  const handleToggleMute = useCallback(() => {
    setIsMuted(prev => {
      const next = !prev;
      soundManager.setMuted(next);
      return next;
    });
  }, []);

  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'default';
  });

  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(() => {
    const saved = safeStorage.getItem('disk_scanner_notifications_enabled');
    if (saved !== null) return saved === 'true';
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission === 'granted';
    }
    return false;
  });

  useEffect(() => {
    safeStorage.setItem('disk_scanner_notifications_enabled', String(notificationsEnabled));
  }, [notificationsEnabled]);

  const handleRequestNotification = useCallback(async () => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const perm = await Notification.requestPermission();
        setNotificationPermission(perm);
        if (perm === 'granted') {
          setNotificationsEnabled(true);
          new Notification('디스크 배드섹터 검사기 알림 활성화', {
            body: '배드섹터 및 심각한 디스크 오류 검출 시 즉각 알림이 전송됩니다.',
            icon: '/favicon.ico'
          });
        }
      } catch (err) {
        console.error('Notification permission request error:', err);
      }
    }
  }, []);

  const handleToggleNotificationsEnabled = useCallback(() => {
    if (notificationPermission !== 'granted') {
      void handleRequestNotification();
      return;
    }
    setNotificationsEnabled(prev => !prev);
  }, [notificationPermission, handleRequestNotification]);

  const [minimizeToTray, setMinimizeToTray] = useState<boolean>(() => {
    return safeStorage.getItem('disk_scanner_minimize_to_tray') === 'true';
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_minimize_to_tray', String(minimizeToTray));
  }, [minimizeToTray]);

  const [nativeOsNotificationsEnabled, setNativeOsNotificationsEnabled] = useState<boolean>(() => {
    return safeStorage.getItem('disk_scanner_native_os_notifications') !== 'false';
  });
  useEffect(() => {
    safeStorage.setItem('disk_scanner_native_os_notifications', String(nativeOsNotificationsEnabled));
  }, [nativeOsNotificationsEnabled]);

  const nativeOsNotificationsRef = useRef<boolean>(nativeOsNotificationsEnabled);
  nativeOsNotificationsRef.current = nativeOsNotificationsEnabled;

  const dispatchNotification = useCallback(
    (title: string, body: string, severity: 'info' | 'warning' | 'critical' = 'info') => {
      if (nativeOsNotificationsRef.current) {
        void invokeTauriNativeNotification(title, body, severity);
      }
      if (
        notificationsEnabled &&
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        try {
          new Notification(title, { body, icon: '/favicon.ico' });
        } catch {
          // Ignore fallback
        }
      }
    },
    [notificationsEnabled]
  );

  return {
    isDarkMode,
    setIsDarkMode,
    handleToggleDarkMode,
    locale,
    handleChangeLocale,
    isMuted,
    setIsMuted,
    handleToggleMute,
    notificationPermission,
    setNotificationPermission,
    notificationsEnabled,
    setNotificationsEnabled,
    handleRequestNotification,
    handleToggleNotificationsEnabled,
    minimizeToTray,
    setMinimizeToTray,
    nativeOsNotificationsEnabled,
    setNativeOsNotificationsEnabled,
    dispatchNotification
  };
}
