const { spawnSync } = require('node:child_process');

function runPowerShell(script, input) {
  let failure = '';
  for (const executable of ['pwsh.exe', 'powershell.exe']) {
    const result = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: String(input ?? ''), encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    if (!result.error && result.status === 0) return result.stdout.trim();
    failure = result.error?.message || result.stderr.trim() || 'PowerShell 执行失败';
  }
  throw new Error(`Windows 本机密钥保护失败：${failure}`);
}

function createDpapiProtector() {
  if (process.platform !== 'win32') throw new Error('模型 API 密钥的加密存储目前需要 Windows DPAPI。');
  return {
    protect(secret) {
      if (!secret) return '';
      return runPowerShell(`Import-Module Microsoft.PowerShell.Security; $plain = [Console]::In.ReadToEnd(); $secure = ConvertTo-SecureString $plain -AsPlainText -Force; [Console]::Out.Write((ConvertFrom-SecureString $secure))`, secret);
    },
    reveal(ciphertext) {
      if (!ciphertext) return '';
      const script = `Import-Module Microsoft.PowerShell.Security; $blob = [Console]::In.ReadToEnd(); $secure = ConvertTo-SecureString $blob; $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure); try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }`;
      return runPowerShell(script, ciphertext);
    },
  };
}

module.exports = { createDpapiProtector };
