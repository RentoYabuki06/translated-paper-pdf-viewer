/**
 * ブラウザの中のモデル(browserEngine.ts)へ翻訳を依頼する。翻訳サーバーを使わない。
 *
 * 依頼の各項目は、llama-server へ送る内容(llamaServer.ts)に合わせている。
 */

import type { BackendInfo, TranslateOptions, TranslateRequest, TranslateResult, TranslatorBackend } from './backend.ts'
import { BROWSER_TOKENS_PER_REQUEST, engineModelId, ensureEngine } from './browserEngine.ts'
import type { EngineConfig } from './browserEngine.ts'
import { buildPfml3Prompt, cleanPfml3Output } from './pfml3.ts'

export class BrowserBackend implements TranslatorBackend {
  private readonly config: EngineConfig

  constructor(config: EngineConfig) {
    this.config = config
  }

  /**
   * モデルの読み込みを待たずに返す。読み込みは、最初の依頼のときに始まる。
   * 読み込みには、モデルのファイルの取得が含まれ、接続の確認の待ち時間(connection.ts)に収まらないためである。
   */
  info(): Promise<BackendInfo> {
    return Promise.resolve({
      modelId: engineModelId(this.config),
      slots: this.config.parallel,
      contextPerSlot: BROWSER_TOKENS_PER_REQUEST,
    })
  }

  async translate(request: TranslateRequest, options: TranslateOptions = {}): Promise<TranslateResult> {
    const { maxTokens, ...pfml3 } = request
    const engine = await ensureEngine(this.config)
    options.signal?.throwIfAborted()

    let raw = ''
    let finishReason: 'stop' | 'length' | 'content_filter' | null = null
    let promptTokens: number | null = null
    let outputTokens: number | null = null
    let tokensPerSecond: number | null = null

    const stream = await engine.createCompletion({
      prompt: buildPfml3Prompt(pfml3),
      stream: true,
      max_tokens: maxTokens,
      // 翻訳は毎回同じ結果になるよう、最も確率の高いトークンを選び続ける。
      temperature: 0,
      top_p: 1,
      min_p: 0,
      penalty_repeat: 1,
      seed: 0,
      ...(options.signal ? { abortSignal: options.signal } : {}),
    })
    for await (const chunk of stream) {
      const choice = chunk.choices[0]
      if (choice?.text) {
        raw += choice.text
        options.onText?.(cleanPfml3Output(raw))
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason
      if (chunk.usage) {
        promptTokens = chunk.usage.prompt_tokens
        outputTokens = chunk.usage.completion_tokens
      }
      if (chunk.timings) {
        promptTokens ??= chunk.timings.prompt_n
        outputTokens ??= chunk.timings.predicted_n
        tokensPerSecond = chunk.timings.predicted_per_second
      }
    }

    return {
      text: cleanPfml3Output(raw),
      stopReason: finishReason === 'stop' ? 'eos' : finishReason === 'length' ? 'limit' : 'unknown',
      promptTokens,
      outputTokens,
      tokensPerSecond,
    }
  }
}
