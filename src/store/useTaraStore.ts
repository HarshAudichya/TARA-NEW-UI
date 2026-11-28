import { create } from 'zustand';
import { io, type Socket } from 'socket.io-client';
import type {
  ActivityEventRecord,
  ActivityTransitionRecord,
  AlertRecord,
  InteractionObservation,
  PublicUser,
  SystemHealthStatus,
  VerificationRunState,
} from '../../shared/types';
import { apiRequest, getAuthToken, setAuthToken } from '../lib/api';

interface TaraState {
  token: string | null;
  user: PublicUser | null;
  authChecked: boolean;
  isDemoSession: boolean;
  socketConnected: boolean;
  health: SystemHealthStatus | null;
  liveAlerts: AlertRecord[];
  unreadAlerts: number;
  liveActivities: ActivityEventRecord[];
  liveInteractions: InteractionObservation[];
  recentTransitions: ActivityTransitionRecord[];
  liveRuns: Record<string, VerificationRunState>;
  enableVoiceAlerts: boolean;
  enableBrowserNotifications: boolean;
  voiceAlertsEnabled: boolean;
  browserNotificationsEnabled: boolean;

  setSession: (user: PublicUser, token: string, isDemo?: boolean) => void;
  clearSession: () => void;
  restoreSession: () => Promise<void>;
  connectSocket: () => void;
  disconnectSocket: () => void;
  setHealth: (health: SystemHealthStatus) => void;
  markAlertsRead: () => void;
  setNotificationPrefs: (prefs: { browser: boolean; voice: boolean }) => void;
  setAlertPreferences: (browserNotifs: boolean, voice: boolean) => void;
  upsertLiveRun: (run: VerificationRunState) => void;
  pushLiveAlert: (alert: AlertRecord) => void;
}

let socketInstance: Socket | null = null;

function speakAlert(alert: AlertRecord) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const utterance = new SpeechSynthesisUtterance(
      `TARA ${alert.severity} alert. ${alert.title}. ${alert.category}.`
    );
    utterance.rate = 1.02;
    utterance.pitch = 1.0;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore TTS error if browser blocks autoplay speech
  }
}

function showBrowserNotification(alert: AlertRecord) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    try {
      new Notification(`TARA ${alert.severity} Alert · ${alert.alertCode}`, {
        body: `${alert.title} — ${alert.description}`,
      });
    } catch {
      // Ignore notification error inside restricted iframe
    }
  }
}

export const useTaraStore = create<TaraState>((set, get) => ({
  token: getAuthToken(),
  user: null,
  authChecked: false,
  isDemoSession: false,
  socketConnected: false,
  health: null,
  liveAlerts: [],
  unreadAlerts: 0,
  liveActivities: [],
  liveInteractions: [],
  recentTransitions: [],
  liveRuns: {},
  enableVoiceAlerts: false,
  enableBrowserNotifications: true,
  voiceAlertsEnabled: false,
  browserNotificationsEnabled: true,

  setSession: (user, token, isDemo = false) => {
    setAuthToken(token);
    set({ token, user, authChecked: true, isDemoSession: isDemo });
    get().connectSocket();
  },

  clearSession: () => {
    setAuthToken(null);
    get().disconnectSocket();
    set({
      token: null,
      user: null,
      authChecked: true,
      isDemoSession: false,
      liveAlerts: [],
      unreadAlerts: 0,
      liveActivities: [],
      liveInteractions: [],
      recentTransitions: [],
      liveRuns: {},
    });
  },

  restoreSession: async () => {
    const token = getAuthToken();
    if (!token) {
      set({ token: null, authChecked: true, user: null });
      return;
    }
    try {
      const data = await apiRequest<{ user: PublicUser }>('/api/auth/me');
      set({
        token,
        user: data.user,
        authChecked: true,
        isDemoSession: data.user.id === 'demo-operator-session',
      });
      get().connectSocket();
    } catch {
      setAuthToken(null);
      set({ token: null, user: null, authChecked: true, isDemoSession: false });
    }
  },

  connectSocket: () => {
    if (socketInstance) return;
    const token = getAuthToken();
    if (!token) return;

    socketInstance = io(window.location.origin, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 5,
    });

    socketInstance.on('connect', () => {
      set({ socketConnected: true });
    });

    socketInstance.on('disconnect', () => {
      set({ socketConnected: false });
    });

    const handleActivity = (act: ActivityEventRecord) => {
      set((s) => ({
        liveActivities: [act, ...s.liveActivities.filter((x) => x.id !== act.id)].slice(0, 80),
      }));
    };
    socketInstance.on('activity.recognized', handleActivity);
    socketInstance.on('activity:recognized', handleActivity);

    socketInstance.on(
      'activity:changed',
      (payload: { transition?: ActivityTransitionRecord }) => {
        if (payload?.transition) {
          set((s) => ({
            recentTransitions: [payload.transition!, ...s.recentTransitions].slice(0, 25),
          }));
        }
      }
    );

    const handleInteraction = (hoi: InteractionObservation) => {
      set((s) => ({
        liveInteractions: [hoi, ...s.liveInteractions.filter((x) => x.id !== hoi.id)].slice(0, 60),
      }));
    };
    socketInstance.on('interaction.detected', handleInteraction);
    socketInstance.on('interaction:detected', handleInteraction);

    const handleRunUpdate = (payload: { experimentId?: string; run?: VerificationRunState }) => {
      if (payload?.run) {
        get().upsertLiveRun(payload.run);
      }
    };
    socketInstance.on('experiment.step.started', handleRunUpdate);
    socketInstance.on('experiment.step.completed', handleRunUpdate);
    socketInstance.on('experiment.deviation.detected', handleRunUpdate);
    socketInstance.on('experiment:step_started', handleRunUpdate);
    socketInstance.on('experiment:step_completed', handleRunUpdate);
    socketInstance.on('experiment:step_deviated', handleRunUpdate);
    socketInstance.on('experiment:verification_pending', handleRunUpdate);
    socketInstance.on('experiment:completed', handleRunUpdate);
    socketInstance.on('experiment:paused', handleRunUpdate);

    socketInstance.on('alert.generated', (alert: AlertRecord) => {
      get().pushLiveAlert(alert);
      const { enableVoiceAlerts, enableBrowserNotifications } = get();
      if (enableBrowserNotifications) showBrowserNotification(alert);
      if (enableVoiceAlerts) speakAlert(alert);
    });

    socketInstance.on('alert.updated', (alert: AlertRecord) => {
      set((s) => ({
        liveAlerts: s.liveAlerts.map((a) => (a.id === alert.id ? alert : a)),
      }));
    });

    socketInstance.on('legacy:voice_alert', (payload: { message?: string }) => {
      if (!get().enableVoiceAlerts || !payload?.message) return;
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      try {
        const utterance = new SpeechSynthesisUtterance(payload.message);
        utterance.rate = 1.0;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utterance);
      } catch {
        // Ignore TTS error if browser blocks autoplay speech
      }
    });

    socketInstance.on('system.health.updated', (health: SystemHealthStatus) => {
      set({ health });
    });
  },

  disconnectSocket: () => {
    if (socketInstance) {
      socketInstance.disconnect();
      socketInstance = null;
    }
    set({ socketConnected: false });
  },

  setHealth: (health) => set({ health }),

  markAlertsRead: () => set({ unreadAlerts: 0 }),

  setNotificationPrefs: ({ browser, voice }) =>
    set({
      enableBrowserNotifications: browser,
      enableVoiceAlerts: voice,
      browserNotificationsEnabled: browser,
      voiceAlertsEnabled: voice,
    }),

  setAlertPreferences: (browserNotifs, voice) =>
    set({
      enableBrowserNotifications: browserNotifs,
      enableVoiceAlerts: voice,
      browserNotificationsEnabled: browserNotifs,
      voiceAlertsEnabled: voice,
    }),

  upsertLiveRun: (run) =>
    set((s) => ({
      liveRuns: { ...s.liveRuns, [run.experimentId]: run },
    })),

  pushLiveAlert: (alert) =>
    set((s) => ({
      liveAlerts: [alert, ...s.liveAlerts.filter((a) => a.id !== alert.id)].slice(0, 60),
      unreadAlerts: s.unreadAlerts + 1,
    })),
}));
