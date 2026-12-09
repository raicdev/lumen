/** Merge conflicts in the editor (features/merge-conflicts.ts) and in the Source Control view, in VS Code's words. */
export const mergeConflicts: Record<string, string> = {
  // Commands
  "Merge Conflict": "マージの競合",
  "Accept Current": "現在の方を取り込む",
  "Accept Incoming": "入力側を取り込む",
  "Accept Both": "両方を取り込む",
  "Accept Selection": "選択項目を取り込む",
  "Accept All Current": "現在の方をすべて取り込む",
  "Accept All Incoming": "入力側をすべて取り込む",
  "Accept All Both": "両方をすべて取り込む",
  "Next Conflict": "次の競合",
  "Previous Conflict": "前の競合",
  "Compare Current Conflict": "現在の競合を比較",

  // Editor
  "Accept Current Change": "現在の変更を取り込む",
  "Accept Incoming Change": "入力側の変更を取り込む",
  "Accept Both Changes": "両方の変更を取り込む",
  "Compare Changes": "変更の比較",
  "(Current Change)": "(現在の変更)",
  "(Incoming Change)": "(入力側の変更)",
  "{0}: Current Changes ↔ Incoming Changes": "{0}: 現在の変更 ↔ 入力側の変更",
  "Editor cursor is not within a merge conflict": "エディターのカーソルがマージの競合の範囲内にありません",
  "No merge conflicts found in this file": "このファイルにマージの競合は見つかりませんでした",
  'Editor cursor is within the common ancestors block, please move it to either the "current" or "incoming" block':
    'エディターのカーソルが共通の上位ブロック内にあります。"現在" または "入力側" のブロックに移動してください',
  "All merge conflicts in {0} are resolved. Save the file, then stage it in Source Control to mark it as resolved.":
    "{0} のマージの競合はすべて解決されました。ファイルを保存してからソース管理でステージすると、解決済みになります。",
  "1 conflict": "1 件の競合",
  "{0} conflicts": "{0} 件の競合",
  "Merge conflicts in this file. Click to go to the next one.": "このファイルのマージの競合です。クリックすると次の競合に移動します。",

  // Source Control
  "Merge Changes": "マージの変更",
  "Stage All Merge Changes": "すべてのマージの変更をステージ",
  "Are you sure you want to stage {0} with merge conflicts?": "マージの競合がある {0} をステージしてもよろしいですか?",
  "Are you sure you want to stage {0} files with merge conflicts?": "マージの競合があるファイル {0} 個をステージしてもよろしいですか?",
};
