const listOf = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export default () => ({
  port: parseInt(process.env.PORT, 10) || 5000,
  secret: {
    jwt: process.env.JWT_SECRET,
    hash: process.env.SECRET,
  },
  plug: {
    bigDataCorp: {
      baseUrl: process.env.BIG_DATA_CORP_BASE_URL,
      token: process.env.BIG_DATA_CORP_TOKEN,
    },
  },
  ai: {
    // Quem responde, na ordem: o próximo entra quando o anterior falha, e quem
    // está sem chave fica de fora (decisão do usuário, 30/12/2026)
    providerOrder: listOf(
      process.env.AI_PROVIDER_ORDER || 'anthropic,openai,gemini,openrouter',
    ),
    // O Claude não ouve áudio; o Gemini segue a instrução de escrever as
    // medidas em algarismos, que a transcrição da OpenAI só recebe como dica
    audioProviderOrder: listOf(
      process.env.AI_AUDIO_PROVIDER_ORDER || 'gemini,openai,openrouter',
    ),
    anthropic: {
      apiKey: process.env.ANTHROPIC_API_KEY,
      model: process.env.AI_ANTHROPIC_MODEL || 'claude-opus-5-6',
      effort: process.env.AI_ANTHROPIC_EFFORT || 'medium',
    },
    openai: {
      apiKey: process.env.OPENAI_API_KEY,
      baseUrl: process.env.AI_OPENAI_BASE_URL || 'https://api.openai.com/v1',
      model: process.env.AI_OPENAI_MODEL || 'gpt-6.2-sol',
      effort: process.env.AI_OPENAI_EFFORT || 'medium',
      transcriptionModel:
        process.env.AI_OPENAI_TRANSCRIPTION_MODEL || 'gpt-transcribe',
    },
    gemini: {
      apiKey: process.env.GEMINI_API_KEY,
      baseUrl:
        process.env.AI_GEMINI_BASE_URL ||
        'https://generativelanguage.googleapis.com/v1beta',
      model: process.env.AI_GEMINI_MODEL || 'gemini-4-hydrogen',
      effort: process.env.AI_GEMINI_EFFORT || 'medium',
      mediaModel: process.env.AI_GEMINI_MEDIA_MODEL || 'gemini-3.5-flash-lite',
    },
    // Daqui para baixo, a OpenRouter, a última opção
    apiKey: process.env.AI_API_KEY,
    baseUrl: process.env.AI_BASE_URL || 'https://openrouter.ai/api/v1',
    model: process.env.AI_MODEL || 'openai/gpt-oss-120b',
    fallbackModels: (process.env.AI_FALLBACK_MODELS || '')
      .split(',')
      .map((model) => model.trim())
      .filter(Boolean),
    modelAutoSelectionEnabled:
      process.env.AI_MODEL_AUTO_SELECTION_ENABLED !== 'false',
    modelAllowlist: (
      process.env.AI_MODEL_ALLOWLIST ||
      // Só modelos com provedor de retenção zero (decisão do PO, 14/10)
      'openai/gpt-oss-120b,google/gemini-3.1-flash-lite'
    )
      .split(',')
      .map((model) => model.trim())
      .filter(Boolean),
    modelBlacklist: (process.env.AI_MODEL_BLACKLIST || '')
      .split(',')
      .map((model) => model.trim())
      .filter(Boolean),
    modelMinContext: parseInt(process.env.AI_MODEL_MIN_CONTEXT, 10) || 128000,
    modelSwitchMinGain:
      parseFloat(process.env.AI_MODEL_SWITCH_MIN_GAIN) || 0.15,
    modelSwitchCooldownDays:
      parseInt(process.env.AI_MODEL_SWITCH_COOLDOWN_DAYS, 10) || 7,
    modelMaxRetries: Number.isNaN(
      parseInt(process.env.AI_MODEL_MAX_RETRIES, 10),
    )
      ? 2
      : parseInt(process.env.AI_MODEL_MAX_RETRIES, 10),
    maxToolCalls: parseInt(process.env.AI_MAX_TOOL_CALLS, 10) || 5,
    maxHistoryMessages: parseInt(process.env.AI_MAX_HISTORY_MESSAGES, 10) || 20,
    // Só endpoints de retenção zero no provedor; 'false' desliga
    zeroDataRetention: process.env.AI_ZERO_DATA_RETENTION !== 'false',
    // O áudio e a foto do pedido (15/12/2026): um modelo que ouve e lê
    // imagem, da lista de retenção zero aprovada pelo PO em 14/10
    mediaModel: process.env.AI_MEDIA_MODEL || 'google/gemini-3.1-flash-lite',
  },
});

export const asaasConfig = {
  token: process.env.ASAAS_TOKEN,
  apiUrl: process.env.ASAAS_API_URL || 'https://api-sandbox.asaas.com/v3',
};
