import type { AccountWindow } from '../core/goals/accounts.ts';

/** Supported dashboard languages. */
export type Lang = 'en' | 'ja';

const EN = {
  generated: 'Generated {at} · {zone}',
  range: 'Date range',
  group: 'Group by',
  theme: 'Switch light and dark themes',
  links: 'Related links',
  range7: '7d',
  range30: '30d',
  range90: '90d',
  range365: '1y',
  env: 'Environment',
  source: 'CLI',
  model: 'Model',
  accountsTitle: 'Account limits',
  account: 'account {n}/{total} ({envs}, name unreported)',
  unnamedAccount: '{envs} (account name unreported)',
  accountCandidate: '{name} (candidate, {envs})',
  allAccounts: 'All accounts',
  allProviders: 'All',
  providers: 'Filter by provider',
  remaining: '{n}% left',
  used: '{n}% used',
  budgetRemaining: '{amount} left',
  resetIn: 'Resets {time}',
  budgets: 'Monthly budget',
  unknown: 'Unknown',
  noData: 'No data',
  usedNoTokens: 'Used (no token count)',
  notReported: 'The CLI has not reported a value',
  stale: 'Stale',
  reset: 'Reset',
  warning: 'Warning',
  critical: 'Critical',
  ok: 'OK',
  elapsed: 'Marker: elapsed share of this window',
  observed: 'Observed in {env} · {ago}',
  sharedLocations: 'Used at',
  projected: 'Projected {n}%',
  unused: 'On pace to leave {n}% unused',
  ahead: 'At this pace, the limit is reached before reset',
  overBudget: 'At this pace, spending will exceed the monthly budget',
  locations: 'Work locations',
  workspace: 'Workspace',
  herdrWorkspaces: 'herdr workspace usage',
  herdrExperimental: 'Experimental: uses herdr 0.9 preview API',
  workResults: 'Task results by project',
  workGenerated: 'Generated',
  workSpan: 'Day span',
  workDays: 'Last {n} days',
  workEmptyProjects: 'No activity: {projects}',
  workDone: 'Done',
  workFailed: 'Failed',
  workRejected: 'Rejected',
  workWaiting: 'Waiting',
  workMerge: 'Merge',
  workProposals: 'Proposals',
  workAttention: 'Attention',
  total: 'Total',
  lastUsed: 'Last day used',
  observation: 'Limit observation',
  lastCollection: 'Last collection',
  collectorVersion: 'Collector version',
  partialToday: 'No collection has arrived today from: {envs}. Today’s totals are partial.',
  missingTodayEnv: '{env} (last {at})',
  listSeparator: ', ',
  missingProfile: '{source} / {account}: No quota reading in the ledger. Check that this profile is signed in.',
  collectionStopped: 'stopped',
  collectionProblem: '{env}: no collection for {hours} h (last {at})',
  collectionNotification: 'tabane: {env} has not collected for {hours} h (last {at})',
  tokens: 'Tokens',
  costUsd: 'API-equivalent cost',
  activeEnvs: 'Active environments',
  cacheRatio: 'Cache ratio',
  previous: 'vs. previous {range}: {delta}',
  noComparison: 'No previous-period comparison',
  cacheNote: 'Cached reads / all input tokens',
  activeNote: 'Locations used during this period',
  dailyTokens: 'Daily tokens',
  weeklyTokens: 'Weekly tokens',
  weeklyHistory: 'Weekly-window history (maximum per cycle)',
  modelShare: 'Model share',
  calendar: 'Days used (1 year)',
  daysUsed: 'Days used',
  currentStreak: 'Current streak',
  longestStreak: 'Longest streak',
  daysUnit: 'd',
  currentCycle: 'In progress',
  completedCycle: 'Completed',
  maximum: 'Maximum',
  other: 'Other',
  problems: 'Problems',
  attention: 'Needs attention',
  accountAlerts: 'Accounts near a limit: {n}',
  stoppedCollectors: 'Stopped collectors: {n}',
  storageProblems: 'Storage problems: {n}',
  chartHint: 'Point to, focus, or tap a chart item for details.',
  footerApi: 'API-equivalent cost is an estimate from public prices; actual subscription charges may differ.',
  footerNetwork: 'This page loads nothing from the network.',
  summary: 'Summary',
  layoutReset: 'Reset layout',
  layoutResetDone: 'Layout reset to the default order and widths',
  movePanel: 'Move panel: {panel}',
  moveHelp: 'Drag to move. Keyboard: Space to pick up, arrow keys to move, Space to drop, Escape to cancel.',
  resizePanel: 'Panel width: {panel}',
  panelPicked: '{panel} picked up, position {pos} of {n}. Arrow keys move, Space drops, Escape cancels.',
  panelMoved: '{panel}: position {pos} of {n}',
  panelDropped: '{panel} placed at position {pos} of {n}',
  panelCancelled: '{panel} returned to position {pos} of {n}',
  panelWidth: '{panel}: {span} of 12 columns',
  panelSize: '{span} / 12 columns · {px}px',
  layoutNote: 'Panel order and widths are kept only in this browser.',
  minutesAgo: '{n} min ago',
  hoursAgo: '{h} h {m} min ago',
  daysAgo: '{n} d ago',
  inDays: 'in {d} d {h} h',
  inHours: 'in {h} h {m} min',
  inMinutes: 'in {n} min',
  today: 'Today',
  yesterday: 'Yesterday',
  weekdayMon: 'Mon',
  weekdayWed: 'Wed',
  weekdayFri: 'Fri',
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Gemini (agy)',
  grok: 'Grok',
  openrouter: 'OpenRouter',
};
const JA: Record<keyof typeof EN, string> = {
  generated: '{at} 生成 · {zone}',
  range: '期間',
  group: '集計軸',
  theme: 'ライトとダークを切り替え',
  links: '関連リンク',
  range7: '7日',
  range30: '30日',
  range90: '90日',
  range365: '1年',
  env: '環境',
  source: 'CLI',
  model: 'モデル',
  accountsTitle: 'アカウントの残量',
  account: 'アカウント{n}/{total}（{envs}、名前の報告なし）',
  unnamedAccount: '{envs}（アカウント名の報告なし）',
  accountCandidate: '{name}（候補、{envs}）',
  allAccounts: 'アカウント合算',
  allProviders: 'すべて',
  providers: 'CLI で絞り込む',
  remaining: '残り {n}%',
  used: '使用 {n}%',
  budgetRemaining: '残り {amount}',
  resetIn: 'リセットまで {time}',
  budgets: '月の予算',
  unknown: '不明',
  noData: '記録なし',
  usedNoTokens: '利用あり（トークン数なし）',
  notReported: 'CLI が値を渡していません',
  stale: '古い',
  reset: 'リセット済み',
  warning: '注意',
  critical: '上限に近い',
  ok: '正常',
  elapsed: '目盛りは枠の時間が経った割合',
  observed: '{env} で{ago}に観測',
  sharedLocations: '使っている作業場所',
  projected: '見込み {n}%',
  unused: 'このペースでは {n}% 未使用の見込み',
  ahead: 'このペースだとリセット前に上限',
  overBudget: 'このペースだと今月の予算を超えます',
  locations: '作業場所',
  workspace: '作業場所',
  herdrWorkspaces: 'herdr の作業場所別の使用量',
  workResults: '作業の結果（プロジェクトごと）',
  workGenerated: '生成日時',
  workSpan: '集計期間',
  workDays: '直近{n}日間',
  workEmptyProjects: '作業なし: {projects}',
  workDone: '完了',
  workFailed: '失敗',
  workRejected: '却下',
  workWaiting: '待機中',
  workMerge: 'マージ',
  workProposals: '提案',
  workAttention: '要確認',
  herdrExperimental: '実験的：herdr 0.9 プレビュー版の API を使用',
  total: '計',
  lastUsed: '最後に使った日',
  observation: '残量の観測',
  lastCollection: '最終収集',
  collectorVersion: '収集バージョン',
  partialToday: '今日の記録がまだ届いていない環境: {envs}。今日の合計は途中の値です。',
  missingTodayEnv: '{env}（最終 {at}）',
  listSeparator: '、',
  missingProfile:
    '{source} / {account}: 台帳に利用枠の記録がありません。このプロファイルのサインインを確認してください。',
  collectionStopped: '停止',
  collectionProblem: '{env}: {hours}時間 collect されていません（最終 {at}）',
  collectionNotification: 'tabane: {env} が{hours}時間 collect していません（最終 {at}）',
  tokens: 'トークン',
  costUsd: 'API 換算額',
  activeEnvs: '使った環境',
  cacheRatio: 'キャッシュの比率',
  previous: '前の{range}より {delta}',
  noComparison: '前の期間との比較なし',
  cacheNote: '入力のうちキャッシュから読んだ割合',
  activeNote: '期間中に記録があった環境',
  dailyTokens: '日別のトークン',
  weeklyTokens: '週別のトークン',
  weeklyHistory: '週の枠の推移（各週の最大）',
  modelShare: 'モデルの割合',
  calendar: '使った日（1年）',
  daysUsed: '使った日',
  currentStreak: '連続',
  longestStreak: '最長',
  daysUnit: '日',
  currentCycle: '途中',
  completedCycle: '終了',
  maximum: '最大',
  other: 'その他',
  problems: '問題',
  attention: '要確認',
  accountAlerts: '上限に近いアカウント {n}件',
  stoppedCollectors: '収集停止 {n}件',
  storageProblems: 'ストレージの問題 {n}件',
  chartHint: 'グラフの項目にポインターを合わせるか、フォーカスまたはタップすると詳細を表示します。',
  footerApi: 'API 換算額は公開価格からの見積もりで、サブスクリプションの実際の請求とは異なります。',
  footerNetwork: 'このページはネットワークから何も読み込みません。',
  summary: '期間の集計',
  layoutReset: '配置を元に戻す',
  layoutResetDone: '配置を既定の順序と幅に戻しました',
  movePanel: 'パネルを移動：{panel}',
  moveHelp: 'ドラッグで移動。キーボードでは Space でつかみ、矢印キーで動かし、Space で置き、Esc で戻します。',
  resizePanel: 'パネルの幅：{panel}',
  panelPicked: '{panel}をつかみました。{n}個中{pos}番目。矢印キーで移動、Space で置く、Esc で戻します。',
  panelMoved: '{panel}：{n}個中{pos}番目',
  panelDropped: '{panel}を{n}個中{pos}番目に置きました',
  panelCancelled: '{panel}を元の位置（{n}個中{pos}番目）に戻しました',
  panelWidth: '{panel}：12列中{span}列',
  panelSize: '{span} / 12列 · {px}px',
  layoutNote: 'パネルの順序と幅は、このブラウザーの中だけに保存します。',
  minutesAgo: '{n}分前',
  hoursAgo: '{h}時間{m}分前',
  daysAgo: '{n}日前',
  inDays: 'あと{d}日{h}時間',
  inHours: 'あと{h}時間{m}分',
  inMinutes: 'あと{n}分',
  today: '今日',
  yesterday: '昨日',
  weekdayMon: '月',
  weekdayWed: '水',
  weekdayFri: '金',
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Gemini (agy)',
  grok: 'Grok',
  openrouter: 'OpenRouter',
};

/** One complete label table for the selected language. */
export function messages(lang: Lang): Readonly<Record<keyof typeof EN, string>> {
  return lang === 'ja' ? JA : EN;
}
/** Substitutes preformatted values into a translated label. */
export function label(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));
}
/** Relative observation age, based only on the supplied generated timestamp. */
export function ageLabel(at: string | null, now: string, lang: Lang): string {
  const t = messages(lang);
  if (at === null) return t.unknown;
  const minutes = Math.max(0, Math.round((Date.parse(now) - Date.parse(at)) / 60000));
  if (minutes < 60) return label(t.minutesAgo, { n: minutes });
  if (minutes >= 1440) return label(t.daysAgo, { n: Math.floor(minutes / 1440) });
  return label(t.hoursAgo, { h: Math.floor(minutes / 60), m: minutes % 60 });
}
/** Relative reset time without consulting the clock. */
export function resetLabel(at: string | null, now: string, lang: Lang): string {
  const t = messages(lang);
  if (at === null) return t.unknown;
  const minutes = Math.max(0, Math.round((Date.parse(at) - Date.parse(now)) / 60000));
  if (minutes >= 1440) return label(t.inDays, { d: Math.floor(minutes / 1440), h: Math.floor((minutes % 1440) / 60) });
  if (minutes >= 60) return label(t.inHours, { h: Math.floor(minutes / 60), m: minutes % 60 });
  return label(t.inMinutes, { n: minutes });
}
/** A relative calendar-day label; ISO day arithmetic is independent of DST. */
export function dayLabel(day: string | null, today: string, lang: Lang): string {
  const t = messages(lang);
  if (day === null) return t.unknown;
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000);
  return days === 0 ? t.today : days === 1 ? t.yesterday : label(t.daysAgo, { n: days });
}
/** Formats an instant in the configured calendar zone and language. */
export function dateLabel(at: string | null, timeZone: string, lang: Lang): string {
  return at === null
    ? messages(lang).unknown
    : new Intl.DateTimeFormat(lang === 'ja' ? 'ja-JP' : 'en-GB', {
        timeZone,
        month: 'numeric',
        day: 'numeric',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(at));
}
/** Displays a known source name or the untrusted source id as plain text. */
export function sourceLabel(source: string, lang: Lang): string {
  const t = messages(lang);
  switch (source) {
    case 'claude':
      return t.claude;
    case 'codex':
      return t.codex;
    case 'agy':
      return t.agy;
    case 'grok':
      return t.grok;
    case 'openrouter':
      return t.openrouter;
    default:
      return source;
  }
}

/** Displays a reported name, a named candidate or the locations reporting the quota. */
export function accountLabel(
  account: Pick<AccountWindow, 'accountLabel' | 'accountCandidate' | 'account' | 'accounts' | 'envs'>,
  lang: Lang,
): string {
  if (account.accountLabel !== undefined) return account.accountLabel;
  const t = messages(lang);
  const envs = account.envs.toSorted().join(' / ');
  if (account.accountCandidate !== undefined)
    return label(t.accountCandidate, { name: account.accountCandidate, envs });
  return account.accounts > 1
    ? label(t.account, { n: account.account, total: account.accounts, envs })
    : label(t.unnamedAccount, { envs });
}
/** Displays a window in the vocabulary of the selected language. */
export function windowLabel(window: string, lang: Lang): string {
  return lang === 'ja' ? (window === '7d' ? '週' : window === '5h' ? '5時間' : window) : window;
}
