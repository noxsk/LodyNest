export type DesktopLocale = 'en' | 'zh_CN' | 'zh_Hant' | 'ja' | 'ko' | 'es' | 'fr' | 'ru';

export interface DesktopMenuCopy {
  serverMenuLabel: string;
  localModeLabel: string;
  connectServerLabel: string;
  manageServersInSettingsLabel: string;
  connectWindowTitle: string;
  hostServerStartLabel: string;
  hostServerStopLabel: string;
  hostServerRunningPrefix: string;
  hostServerStartingLabel: string;
  hostBootTitle: string;
  hostBootSubtitle: string;
  meshMenuLabel: string;
  meshStartLabel: string;
  meshStopLabel: string;
  meshRunningPrefix: string;
  manageMeshInSettingsLabel: string;
}

export interface CloudFailureCopy {
  pageTitle: string;
  headingPrefix: string;
  bodyPrefix: string;
  bodySuffix: string;
  useLocalMode: string;
  retry: string;
  connectAnother: string;
}

const TRADITIONAL_CHINESE_SUBTAGS = new Set(['hant', 'tw', 'hk', 'mo']);
const BASE_SUBTAG_MAP: Partial<Record<string, DesktopLocale>> = {
  en: 'en',
  ja: 'ja',
  ko: 'ko',
  es: 'es',
  fr: 'fr',
  ru: 'ru',
};

const SUPPORTED_SET = new Set<string>(['en', 'zh_CN', 'zh_Hant', 'ja', 'ko', 'es', 'fr', 'ru']);

export function normalizeDesktopLocale(tag: string | null | undefined): DesktopLocale | null {
  if (typeof tag !== 'string') return null;
  const trimmed = tag.trim();
  if (!trimmed) return null;
  if (SUPPORTED_SET.has(trimmed)) return trimmed as DesktopLocale;

  const parts = trimmed.toLowerCase().split(/[-_]/).filter(Boolean);
  const base = parts[0];
  if (!base) return null;
  if (base === 'zh') {
    for (let i = 1; i < parts.length; i += 1) {
      if (TRADITIONAL_CHINESE_SUBTAGS.has(parts[i]!)) {
        return 'zh_Hant';
      }
    }
    return 'zh_CN';
  }
  return BASE_SUBTAG_MAP[base] ?? null;
}

export function resolveDesktopLocale(
  candidates: readonly (string | null | undefined)[]
): DesktopLocale {
  for (const candidate of candidates) {
    const matched = normalizeDesktopLocale(candidate);
    if (matched) return matched;
  }
  return 'en';
}

export const DESKTOP_MENU_COPY: Record<DesktopLocale, DesktopMenuCopy> = {
  en: {
    serverMenuLabel: 'Server',
    localModeLabel: 'Local Mode (No Server)',
    connectServerLabel: 'Connect a Server…',
    manageServersInSettingsLabel: 'Manage Servers in Settings…',
    connectWindowTitle: 'Connect to LodyNest Server',
    hostServerStartLabel: 'Start Server on This Device',
    hostServerStopLabel: 'Stop Server on This Device',
    hostServerRunningPrefix: 'This Device Server: Running',
    hostServerStartingLabel: 'This Device Server: Starting…',
    hostBootTitle: 'Starting LodyNest Server…',
    hostBootSubtitle: 'Preparing embedded Convex backend, TLS certificates, and local Agent Host.',
    meshMenuLabel: 'Mesh Network',
    meshStartLabel: 'Turn On Personal Mesh',
    meshStopLabel: 'Turn Off Mesh Network',
    meshRunningPrefix: 'Mesh Network: On',
    manageMeshInSettingsLabel: 'Mesh Network Settings…',
  },
  zh_CN: {
    serverMenuLabel: '服务器',
    localModeLabel: '本地模式（无需服务器）',
    connectServerLabel: '连接服务器…',
    manageServersInSettingsLabel: '在设置中管理服务器…',
    connectWindowTitle: '连接到 LodyNest 服务器',
    hostServerStartLabel: '在本机启动服务器',
    hostServerStopLabel: '停止本机服务器',
    hostServerRunningPrefix: '本机服务器：运行中',
    hostServerStartingLabel: '本机服务器：正在启动…',
    hostBootTitle: '正在启动本机 LodyNest 服务器…',
    hostBootSubtitle: '正在初始化内嵌 Convex 后端、TLS 证书与本机 Agent 宿主机。',
    meshMenuLabel: 'Mesh 组网',
    meshStartLabel: '开启个人组网',
    meshStopLabel: '停止 Mesh 组网',
    meshRunningPrefix: 'Mesh 组网：运行中',
    manageMeshInSettingsLabel: 'Mesh 组网设置…',
  },
  zh_Hant: {
    serverMenuLabel: '伺服器',
    localModeLabel: '本機模式（無需伺服器）',
    connectServerLabel: '連線伺服器…',
    manageServersInSettingsLabel: '在設定中管理伺服器…',
    connectWindowTitle: '連線至 LodyNest 伺服器',
    hostServerStartLabel: '在本機啟動伺服器',
    hostServerStopLabel: '停止本機伺服器',
    hostServerRunningPrefix: '本機伺服器：執行中',
    hostServerStartingLabel: '本機伺服器：正在啟動…',
    hostBootTitle: '正在啟動本機 LodyNest 伺服器…',
    hostBootSubtitle: '正在初始化內嵌 Convex 後端、TLS 憑證與本機 Agent 宿主機。',
    meshMenuLabel: 'Mesh 組網',
    meshStartLabel: '開啟個人組網',
    meshStopLabel: '停止 Mesh 組網',
    meshRunningPrefix: 'Mesh 組網：執行中',
    manageMeshInSettingsLabel: 'Mesh 組網設定…',
  },
  ja: {
    serverMenuLabel: 'サーバー',
    localModeLabel: 'ローカルモード（サーバー不要）',
    connectServerLabel: 'サーバーに接続…',
    manageServersInSettingsLabel: '設定でサーバーを管理…',
    connectWindowTitle: 'LodyNest サーバーに接続',
    hostServerStartLabel: 'このデバイスでサーバーを起動',
    hostServerStopLabel: 'このデバイスのサーバーを停止',
    hostServerRunningPrefix: 'このデバイスのサーバー: 実行中',
    hostServerStartingLabel: 'このデバイスのサーバー: 起動中…',
    hostBootTitle: 'LodyNest サーバーを起動中…',
    hostBootSubtitle: '内蔵 Convex バックエンド、TLS 証明書、ローカル Agent ホストを準備しています。',
    meshMenuLabel: 'Mesh ネットワーク',
    meshStartLabel: '個人 Mesh をオンにする',
    meshStopLabel: 'Mesh をオフにする',
    meshRunningPrefix: 'Mesh ネットワーク: オン',
    manageMeshInSettingsLabel: 'Mesh ネットワーク設定…',
  },
  ko: {
    serverMenuLabel: '서버',
    localModeLabel: '로컬 모드 (서버 불필요)',
    connectServerLabel: '서버 연결…',
    manageServersInSettingsLabel: '설정에서 서버 관리…',
    connectWindowTitle: 'LodyNest 서버에 연결',
    hostServerStartLabel: '이 기기에서 서버 시작',
    hostServerStopLabel: '이 기기의 서버 중지',
    hostServerRunningPrefix: '이 기기 서버: 실행 중',
    hostServerStartingLabel: '이 기기 서버: 시작 중…',
    hostBootTitle: 'LodyNest 서버 시작 중…',
    hostBootSubtitle: '내장 Convex 백엔드, TLS 인증서 및 로컬 Agent 호스트를 준비하고 있습니다.',
    meshMenuLabel: 'Mesh 네트워크',
    meshStartLabel: '개인 Mesh 켜기',
    meshStopLabel: 'Mesh 네트워크 끄기',
    meshRunningPrefix: 'Mesh 네트워크: 켜짐',
    manageMeshInSettingsLabel: 'Mesh 네트워크 설정…',
  },
  es: {
    serverMenuLabel: 'Servidor',
    localModeLabel: 'Modo local (sin servidor)',
    connectServerLabel: 'Conectar un servidor…',
    manageServersInSettingsLabel: 'Gestionar servidores en Ajustes…',
    connectWindowTitle: 'Conectar al servidor LodyNest',
    hostServerStartLabel: 'Iniciar servidor en este dispositivo',
    hostServerStopLabel: 'Detener servidor en este dispositivo',
    hostServerRunningPrefix: 'Servidor en este dispositivo: Activo',
    hostServerStartingLabel: 'Servidor en este dispositivo: Iniciando…',
    hostBootTitle: 'Iniciando servidor LodyNest…',
    hostBootSubtitle: 'Preparando backend Convex integrado, certificados TLS y host Agent local.',
    meshMenuLabel: 'Red Mesh',
    meshStartLabel: 'Activar Mesh personal',
    meshStopLabel: 'Desactivar Red Mesh',
    meshRunningPrefix: 'Red Mesh: Activa',
    manageMeshInSettingsLabel: 'Ajustes de Red Mesh…',
  },
  fr: {
    serverMenuLabel: 'Serveur',
    localModeLabel: 'Mode local (sans serveur)',
    connectServerLabel: 'Connecter un serveur…',
    manageServersInSettingsLabel: 'Gérer les serveurs dans Réglages…',
    connectWindowTitle: 'Se connecter au serveur LodyNest',
    hostServerStartLabel: 'Démarrer le serveur sur cet appareil',
    hostServerStopLabel: 'Arrêter le serveur sur cet appareil',
    hostServerRunningPrefix: 'Serveur local : Actif',
    hostServerStartingLabel: 'Serveur local : Démarrage…',
    hostBootTitle: 'Démarrage du serveur LodyNest…',
    hostBootSubtitle: 'Préparation du backend Convex intégré, des certificats TLS et de l’hôte Agent local.',
    meshMenuLabel: 'Réseau Mesh',
    meshStartLabel: 'Activer le Mesh personnel',
    meshStopLabel: 'Désactiver le réseau Mesh',
    meshRunningPrefix: 'Réseau Mesh : Actif',
    manageMeshInSettingsLabel: 'Réglages du réseau Mesh…',
  },
  ru: {
    serverMenuLabel: 'Сервер',
    localModeLabel: 'Локальный режим (без сервера)',
    connectServerLabel: 'Подключить сервер…',
    manageServersInSettingsLabel: 'Управление серверами в настройках…',
    connectWindowTitle: 'Подключение к серверу LodyNest',
    hostServerStartLabel: 'Запустить сервер на этом устройстве',
    hostServerStopLabel: 'Остановить сервер на этом устройстве',
    hostServerRunningPrefix: 'Сервер на устройстве: Работает',
    hostServerStartingLabel: 'Сервер на устройстве: Запуск…',
    hostBootTitle: 'Запуск сервера LodyNest…',
    hostBootSubtitle: 'Подготовка встроенного Convex, TLS-сертификатов и локального Agent-хоста.',
    meshMenuLabel: 'Сеть Mesh',
    meshStartLabel: 'Включить личную сеть Mesh',
    meshStopLabel: 'Остановить сеть Mesh',
    meshRunningPrefix: 'Сеть Mesh: Активна',
    manageMeshInSettingsLabel: 'Настройки сети Mesh…',
  },
};

export const CLOUD_FAILURE_COPY: Record<DesktopLocale, CloudFailureCopy> = {
  en: {
    pageTitle: 'Unable to connect — LodyNest',
    headingPrefix: 'Could not reach',
    bodyPrefix: 'LodyNest could not connect to',
    bodySuffix: '.',
    useLocalMode: 'Use Local Mode (No Server)',
    retry: 'Retry connection',
    connectAnother: 'Switch or connect another server',
  },
  zh_CN: {
    pageTitle: '无法连接服务器 — LodyNest',
    headingPrefix: '无法连接到',
    bodyPrefix: 'LodyNest 无法访问服务器',
    bodySuffix: '。',
    useLocalMode: '使用本地模式（无需服务器）',
    retry: '重新连接',
    connectAnother: '切换或连接其他服务器',
  },
  zh_Hant: {
    pageTitle: '無法連線伺服器 — LodyNest',
    headingPrefix: '無法連線至',
    bodyPrefix: 'LodyNest 無法存取伺服器',
    bodySuffix: '。',
    useLocalMode: '使用本機模式（無需伺服器）',
    retry: '重新連線',
    connectAnother: '切換或連線其他伺服器',
  },
  ja: {
    pageTitle: '接続できません — LodyNest',
    headingPrefix: '接続できませんでした:',
    bodyPrefix: 'LodyNest はサーバーに接続できませんでした:',
    bodySuffix: '',
    useLocalMode: 'ローカルモードを使用（サーバー不要）',
    retry: '再接続',
    connectAnother: '別のサーバーに切り替え・接続',
  },
  ko: {
    pageTitle: '연결할 수 없음 — LodyNest',
    headingPrefix: '연결할 수 없음:',
    bodyPrefix: 'LodyNest가 서버에 연결할 수 없습니다:',
    bodySuffix: '',
    useLocalMode: '로컬 모드 사용 (서버 불필요)',
    retry: '다시 연결',
    connectAnother: '다른 서버 전환 또는 연결',
  },
  es: {
    pageTitle: 'No se puede conectar — LodyNest',
    headingPrefix: 'No se pudo conectar con',
    bodyPrefix: 'LodyNest no pudo conectarse a',
    bodySuffix: '.',
    useLocalMode: 'Usar modo local (sin servidor)',
    retry: 'Reintentar conexión',
    connectAnother: 'Cambiar o conectar otro servidor',
  },
  fr: {
    pageTitle: 'Connexion impossible — LodyNest',
    headingPrefix: 'Impossible de joindre',
    bodyPrefix: 'LodyNest n’a pas pu se connecter à',
    bodySuffix: '.',
    useLocalMode: 'Utiliser le mode local (sans serveur)',
    retry: 'Réessayer la connexion',
    connectAnother: 'Changer ou connecter un autre serveur',
  },
  ru: {
    pageTitle: 'Не удалось подключиться — LodyNest',
    headingPrefix: 'Нет связи с',
    bodyPrefix: 'LodyNest не удалось подключиться к',
    bodySuffix: '.',
    useLocalMode: 'Локальный режим (без сервера)',
    retry: 'Повторить подключение',
    connectAnother: 'Переключить или подключить другой сервер',
  },
};

export function getDesktopMenuCopy(locale: DesktopLocale): DesktopMenuCopy {
  return DESKTOP_MENU_COPY[locale] ?? DESKTOP_MENU_COPY.en;
}

export function getCloudFailureCopy(locale: DesktopLocale): CloudFailureCopy {
  return CLOUD_FAILURE_COPY[locale] ?? CLOUD_FAILURE_COPY.en;
}

const PREFERRED_SYSTEM_LANGUAGES_ARG_PREFIX = '--lody-preferred-system-languages=';

function sanitizeLanguageList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, 32);
}

export function serializePreferredSystemLanguagesArg(languages: readonly string[]): string {
  return `${PREFERRED_SYSTEM_LANGUAGES_ARG_PREFIX}${encodeURIComponent(
    JSON.stringify(sanitizeLanguageList(languages))
  )}`;
}

export function readPreferredSystemLanguagesArg(argv: readonly string[]): string[] {
  const arg = argv.find((value) => value.startsWith(PREFERRED_SYSTEM_LANGUAGES_ARG_PREFIX));
  if (!arg) return [];
  try {
    const encoded = arg.slice(PREFERRED_SYSTEM_LANGUAGES_ARG_PREFIX.length);
    return sanitizeLanguageList(JSON.parse(decodeURIComponent(encoded)));
  } catch {
    return [];
  }
}
