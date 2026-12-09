/** Local History: the Timeline source, its actions and commands, and the workbench.localHistory settings. */
export const localHistory: Record<string, string> = {
  // Timeline source and entries
  "Local History": "ローカル履歴",
  "File Saved": "ファイルが保存されました",
  "File Restored": "ファイルが復元されました",
  "File Renamed": "ファイルの名前が変更されました",
  "File Moved": "ファイルが移動されました",
  "Compare with File": "ファイルと比較",
  "Compare with Previous": "以前と比較",
  "Show Contents": "内容の表示",
  "Restore Contents": "内容の復元",
  "Do you want to restore the contents of '{0}'?": "'{0}' の内容を復元しますか?",
  "Restoring will discard any unsaved changes.": "復元すると、保存されていない変更はすべて破棄されます。",
  "Unable to restore '{0}': {1}": "'{0}' を復元できません: {1}",
  "The local history entry no longer exists.": "このローカル履歴エントリは存在しません。",
  "Enter the new name of the local history entry": "ローカル履歴エントリの新しい名前を入力してください",
  "Do you want to delete the local history entry of '{0}' from {1}?": "{1} の '{0}' のローカル履歴エントリを削除しますか?",
  "This action is irreversible!": "この操作は元に戻せません。",

  // Commands
  "Create Entry": "エントリの作成",
  "Find Entry to Restore": "復元するエントリの検索",
  "Delete All": "すべて削除",
  "Create Local History Entry": "ローカル履歴エントリの作成",
  "Enter the new name of the local history entry for '{0}'": "'{0}' のローカル履歴エントリの新しい名前を入力してください",
  "Local history is only available for saved files.": "ローカル履歴は保存済みのファイルでのみ使用できます。",
  "Unable to create a local history entry for '{0}': {1}": "'{0}' のローカル履歴エントリを作成できません: {1}",
  "No entry was added: '{0}' is unchanged since its last entry, or larger than the size limit.":
    "エントリは追加されませんでした: '{0}' は前回のエントリから変更されていないか、サイズの上限を超えています。",
  "There is no local history yet.": "ローカル履歴はまだありません。",
  "Select the file to show local history for": "ローカル履歴を表示するファイルを選択してください",
  "Select the local history entry to restore": "復元するローカル履歴エントリを選択してください",
  "Do you want to delete all entries of all files in local history?": "ローカル履歴内のすべてのファイルのすべてのエントリを削除しますか?",
  "Unable to delete the local history: {0}": "ローカル履歴を削除できません: {0}",

  // Settings
  "Local History: Enabled": "ローカル履歴: 有効",
  "Keep a copy of a file each time it is saved, to compare or restore it later from the Timeline.":
    "ファイルを保存するたびにコピーを保持し、後でタイムラインから比較や復元ができるようにします。",
  "Local History: Max File Entries": "ローカル履歴: 最大ファイル エントリ数",
  "The number of local history entries kept per file. The oldest entries are removed first.":
    "ファイルごとに保持するローカル履歴エントリの数です。古いエントリから削除されます。",
  "Local History: Max File Size": "ローカル履歴: 最大ファイル サイズ",
  "Files larger than this size (in KB) are not added to the local history.": "このサイズ (KB) より大きいファイルはローカル履歴に追加されません。",
  "Local History: Merge Window": "ローカル履歴: マージ ウィンドウ",
  "A save within this many seconds of the last entry from the same source replaces that entry instead of adding one.":
    "同じソースの最後のエントリからこの秒数以内に保存すると、エントリを追加せずにそのエントリを置き換えます。",
  "Local History: Exclude": "ローカル履歴: 除外",
  "Glob patterns of files to leave out of the local history, separated by commas (for example **/node_modules/**, *.log).":
    "ローカル履歴に含めないファイルの glob パターンです。コンマで区切って指定します (例: **/node_modules/**, *.log)。",
};
