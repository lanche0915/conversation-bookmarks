// 使用发布版的真实弹窗布局，在隐藏窗体上检查不同 DPI，不写入用户设置。
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {SAVE_DIALOG} from '../桌面版/ChatGPT标记助手.mjs';

const script = SAVE_DIALOG.slice(0,SAVE_DIALOG.indexOf('  $form.Add_Shown('))
  .replace(/^  \$resume = .*$/m, '');
assert.ok(script.includes('function Update-DialogLayout') && !script.includes('ShowDialog('));
const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',
  "$ErrorActionPreference='Stop';"+script+`
  try {
    $real = Get-DialogDpi $form
    if ($real -le 0) { throw 'Invalid DPI' }
    foreach ($dpi in 96,120,144,168,192,240,288,96,$real) {
      Update-DialogLayout $dpi
      $k=$dpi/96.0
      if ($form.ClientSize.Width -ne [int](410*$k) -or $form.ClientSize.Height -ne [int](196*$k)) { throw "ClientSize $dpi" }
      if ($save.Left -le $no.Right -or $always.Bottom -ge $save.Top) { throw "Overlap $dpi" }
      foreach ($item in $form.Controls) {
        if (!$form.ClientRectangle.Contains($item.Bounds)) { throw "Bounds $dpi" }
        if ([Math]::Abs($item.Font.Size - (14*$k)) -gt 0.01) { throw "Font $dpi" }
        $width = [Windows.Forms.TextRenderer]::MeasureText($item.Text,$item.Font).Width
        if ($width -gt $item.Width) { throw "Text $dpi" }
      }
    }
    'PASS'
  } finally { $form.Dispose() }
`],{windowsHide:true, encoding:'utf8'});
assert.equal(result.trim(),'PASS');
console.log('通过退出弹窗 100% 至 300% 缩放、重复切换及当前显示器 DPI 检验。');
