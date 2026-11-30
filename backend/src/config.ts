const num = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
};

const list = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

const appEnv = process.env.APP_ENV ?? 'local';

export const config = {
  port: num(process.env.PORT, 3000),
  // «local» (por defecto) solo avisa de los valores de ejemplo; «production» se niega a arrancar con ellos y cierra CORS.
  appEnv,
  // Orígenes del navegador autorizados a llamar a la API desde otro dominio (solo cuenta con APP_ENV=production)
  corsOrigins: list(process.env.CORS_ORIGINS),
  // Peticiones por minuto y por dirección (0 = sin límite). Por defecto solo se activa con APP_ENV=production.
  rateLimitPerMinute: num(process.env.RATE_LIMIT_PER_MINUTE, appEnv === 'production' ? 600 : 0),
  // Detrás de un balanceador: cuántos saltos de proxy confiar para leer la dirección real (Express «trust proxy»)
  trustProxy: process.env.TRUST_PROXY ?? '',
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgres://multicanal:multicanal@localhost:5433/multicanal',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6380',
  ringTimeoutMs: num(process.env.RING_TIMEOUT_MS, 20000),
  // Cuánto espera en cola una llamada cuando no hay agentes disponibles (0 = no hay cola)
  queueTimeoutMs: num(process.env.QUEUE_TIMEOUT_MS, 30000),
  // Cuánto se espera a que un agente vuelva (recarga de página, parpadeo de red) antes de darlo por desconectado
  disconnectGraceMs: num(process.env.DISCONNECT_GRACE_MS, 5000),
  // Tras arrancar, cuánto se espera antes de marcar como desconectados a los agentes que no volvieron (0 = no hacerlo)
  startupReconcileMs: num(process.env.STARTUP_RECONCILE_MS, 15000),
  sweepIntervalMs: num(process.env.SWEEP_INTERVAL_MS, 1000),
  // Detección de agentes caídos en silencio (sin cierre limpio): el servidor le manda un ping a cada consola cada
  // SOCKET_PING_INTERVAL_MS y, si no responde en SOCKET_PING_TIMEOUT_MS, la da por caída. Socket.IO trae 25 s + 20 s.
  socketPingIntervalMs: num(process.env.SOCKET_PING_INTERVAL_MS, 5000),
  socketPingTimeoutMs: num(process.env.SOCKET_PING_TIMEOUT_MS, 5000),
  // Herramientas de simulación del panel (carrera, ráfaga, latencia por agente). Por defecto, apagadas en producción.
  simulatorEnabled: process.env.SIMULATOR_ENABLED ? process.env.SIMULATOR_ENABLED === 'true' : appEnv !== 'production',
  // Una llamada cuenta como «facturable» si el agente habló al menos tantos segundos (regla de Live Calls de Ecomfy)
  billableMinSeconds: num(process.env.BILLABLE_MIN_SECONDS, 20),
  // Llave para que Prometheus lea /api/metrics sin sesión (Authorization: Bearer <llave>). Vacía = solo con sesión de administrador
  metricsToken: process.env.METRICS_TOKEN ?? '',
  // Devoluciones de llamada: cuánto tiempo sigue vigente una tarea sin tomar (ms) antes de darse por vencida. 0 = apagadas
  callbackTtlMs: num(process.env.CALLBACK_TTL_MS, 4 * 60 * 60 * 1000),
  dbPoolSize: num(process.env.DB_POOL_SIZE, 20),
  // Proveedor telefónico inicial: solo se usa la primera vez que arranca el sistema con la base vacía.
  // Después los proveedores se gestionan desde el administrador.
  telephonyProvider: process.env.TELEPHONY_PROVIDER ?? 'simulated',
  // URL pública con la que el proveedor llama a nuestros webhooks (entra en el cálculo de la firma)
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, ''),
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID ?? '',
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN ?? '',
  telnyxApiKey: process.env.TELNYX_API_KEY ?? '',
  // clave pública de la aplicación en Telnyx (base64), con la que se valida la firma de sus webhooks
  telnyxPublicKey: process.env.TELNYX_PUBLIC_KEY ?? '',
  // IA local (agente Leia). Apagada por defecto: sin AI_ENABLED=true no se hace ninguna llamada a Ollama ni a Kokoro.
  aiEnabled: process.env.AI_ENABLED === 'true',
  ollamaUrl: (process.env.OLLAMA_URL ?? 'http://localhost:11434').replace(/\/+$/, ''),
  ollamaModel: process.env.OLLAMA_MODEL ?? 'gemma3:4b',
  ollamaTimeoutSeconds: num(process.env.OLLAMA_TIMEOUT_SECONDS, 90),
  kokoroUrl: (process.env.KOKORO_URL ?? 'http://localhost:8880').replace(/\/+$/, ''),
  kokoroVoice: process.env.KOKORO_VOICE ?? 'ef_dora',
  kokoroTimeoutSeconds: num(process.env.KOKORO_TIMEOUT_SECONDS, 30),
  // Voz a texto (lo que dice la persona por el micrófono): servidor compatible con la API de transcripción de OpenAI
  whisperUrl: (process.env.WHISPER_URL ?? 'http://localhost:8000').replace(/\/+$/, ''),
  whisperModel: process.env.WHISPER_MODEL ?? 'Systran/faster-whisper-small',
  whisperLanguage: process.env.WHISPER_LANGUAGE ?? 'es',
  whisperTimeoutSeconds: num(process.env.WHISPER_TIMEOUT_SECONDS, 60),
  adminUser: process.env.ADMIN_USER ?? 'admin',
  adminPassword: process.env.ADMIN_PASSWORD ?? 'admin123',
  jwtSecret: process.env.JWT_SECRET ?? 'cambia-este-secreto-en-produccion',
  // Llave con la que se cifran las credenciales de los proveedores en la base de datos (por defecto, JWT_SECRET)
  secretsKey: process.env.SECRETS_KEY ?? process.env.JWT_SECRET ?? 'cambia-este-secreto-en-produccion',
  // Intentos de ingreso fallidos seguidos (mismo usuario y dirección) antes de bloquear, y por cuántos segundos (0 = sin freno)
  loginMaxFailures: num(process.env.LOGIN_MAX_FAILURES, 5),
  loginLockSeconds: num(process.env.LOGIN_LOCK_SECONDS, 900),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '12h',
};
