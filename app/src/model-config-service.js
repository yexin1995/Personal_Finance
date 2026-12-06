const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createDpapiProtector } = require('./secret-protector');

function createModelConfigStore(filePath, protector = createDpapiProtector()) {
  const targetPath = path.resolve(filePath);
  function read() {
    if (!fs.existsSync(targetPath)) return { activeId: null, models: [] };
    const saved = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    if (!saved || !Array.isArray(saved.models)) throw new Error('本地模型配置文件格式损坏。');
    return saved;
  }
  function write(value) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const temporary = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { fs.renameSync(temporary, targetPath); }
    catch (error) { try { fs.unlinkSync(temporary); } catch { /* best-effort temp cleanup */ } throw error; }
  }
  function safeModel(model) {
    const { encryptedApiKey, ...publicFields } = model;
    return { ...publicFields, hasApiKey: Boolean(encryptedApiKey) };
  }
  function list() {
    const config = read();
    return { activeId: config.activeId, models: config.models.map(safeModel) };
  }
  function save(payload) {
    const config = read();
    const current = payload.id ? config.models.find((model) => model.id === String(payload.id)) : null;
    if (payload.id && !current) throw new Error('找不到这个模型配置。');
    const name = String(payload.name ?? current?.name ?? '').trim();
    const baseUrl = normalizeBaseUrl(payload.baseUrl ?? current?.baseUrl ?? '');
    const modelName = String(payload.model ?? current?.model ?? '').trim();
    const apiKey = String(payload.apiKey ?? '').trim();
    if (!name || name.length > 60) throw new Error('请填写模型配置名称（最多 60 个字符）。');
    if (!modelName || modelName.length > 120) throw new Error('请填写模型名称（最多 120 个字符）。');
    if (!apiKey && !current?.encryptedApiKey) throw new Error('新增配置时必须填写 API Key。');
    const saved = { id: current?.id || crypto.randomUUID(), name, baseUrl, model: modelName,
      encryptedApiKey: apiKey ? protector.protect(apiKey) : current.encryptedApiKey,
      keyLastFour: apiKey ? apiKey.slice(-4) : current?.keyLastFour || '',
      createdAt: current?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    if (current) config.models[config.models.findIndex((item) => item.id === current.id)] = saved;
    else config.models.push(saved);
    if (!config.activeId) config.activeId = saved.id;
    write(config);
    return safeModel(saved);
  }
  function activate(id) {
    const config = read();
    if (!config.models.some((model) => model.id === String(id))) throw new Error('找不到这个模型配置。');
    config.activeId = String(id); write(config);
    return list();
  }
  function remove(id) {
    const config = read();
    const index = config.models.findIndex((model) => model.id === String(id));
    if (index < 0) throw new Error('找不到这个模型配置。');
    const [deleted] = config.models.splice(index, 1);
    if (config.activeId === deleted.id) config.activeId = config.models[0]?.id || null;
    write(config);
    return list();
  }
  function getActiveCredentials() {
    const config = read();
    const model = config.models.find((item) => item.id === config.activeId);
    if (!model) return null;
    return { ...safeModel(model), apiKey: protector.reveal(model.encryptedApiKey) };
  }
  return { activate, getActiveCredentials, list, remove, save };
}

function normalizeBaseUrl(value) {
  let parsed;
  try { parsed = new URL(String(value ?? '').trim()); } catch { throw new Error('API 地址格式无效。'); }
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && localHost)) throw new Error('API 地址必须使用 HTTPS（本机地址可使用 HTTP）。');
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('API 地址不能包含账号、密码、查询参数或片段。');
  return parsed.toString().replace(/\/+$/, '');
}

module.exports = { createModelConfigStore, normalizeBaseUrl };
