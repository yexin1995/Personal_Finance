async function requestChatCompletion(credentials, { system, input, fetchImpl = fetch, timeoutMs = 45000 }) {
  if (!credentials?.apiKey || !credentials?.baseUrl || !credentials?.model) throw new Error('请先在设置中填写 API Key 并选择一个模型配置。');
  let endpoint;
  try { endpoint = new URL(`${credentials.baseUrl.replace(/\/+$/, '')}/chat/completions`); }
  catch { throw new Error('当前模型 API 地址无效。'); }
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST', headers: { authorization: `Bearer ${credentials.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: credentials.model, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }], temperature: 0.2 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw new Error('模型请求超时，请稍后重试。');
    throw new Error('无法连接模型服务，请检查网络和 API 地址。');
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('模型服务拒绝了请求，请检查 API Key。');
    if (response.status === 429) throw new Error('模型服务当前请求过多或额度不足，请稍后重试。');
    throw new Error(`模型服务返回错误（HTTP ${response.status}）。`);
  }
  let payload;
  try { payload = await response.json(); } catch { throw new Error('模型服务返回的数据无法读取。'); }
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('模型没有返回可用内容。');
  return { content: content.trim(), model: credentials.model };
}

module.exports = { requestChatCompletion };
