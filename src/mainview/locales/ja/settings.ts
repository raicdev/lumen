/** The Settings editor and the built-in settings (lib/settings.ts SETTINGS_SCHEMA). */
export const settings: Record<string, string> = {
  Settings: "設定",
  "Search settings": "設定の検索",
  "Setting categories": "設定のカテゴリ",
  "Edit the settings of one language (extension defaults included)": "1 つの言語の設定を編集します (拡張機能の既定値を含む)",
  "Settings language": "設定の言語",
  "All languages": "すべての言語",
  Modified: "変更済み",
  "Close (Esc)": "閉じる (Esc)",
  "No settings found.": "設定が見つかりません。",
  "Reset to default": "既定値にリセット",
  "Edit in settings.json": "settings.json で編集",
  Remove: "削除",
  Pattern: "パターン",
  "Add Pattern": "パターンの追加",
  Item: "項目",
  Value: "値",
  "Add Item": "項目の追加",
  Column: "列",
  "When: {0}": "条件: {0}",

  "Font Size": "フォント サイズ",
  "Controls the font size in pixels.": "フォント サイズをピクセル単位で制御します。",
  "Font Family": "フォント ファミリ",
  "Controls the font family.": "フォント ファミリを制御します。",
  "Tab Size": "タブのサイズ",
  "The number of spaces a tab is equal to.": "1 つのタブに相当するスペースの数。",
  "Insert Spaces": "スペースの挿入",
  "Insert spaces when pressing Tab.": "Tab キーを押すとスペースが挿入されます。",
  "Detect Indentation": "インデントの検出",
  "Edit each file with the indentation it already uses (tabs or spaces, and how many) instead of Tab Size and Insert Spaces.":
    "タブのサイズとスペースの挿入の代わりに、各ファイルが既に使っているインデント (タブかスペースか、その数) で編集します。",
  "Word Wrap": "右端で折り返す",
  "Controls how lines should wrap.": "行の折り返し方法を制御します。",
  "Line Numbers": "行番号",
  "Controls the display of line numbers.": "行番号の表示を制御します。",
  "Render Whitespace": "空白文字の表示",
  "Controls how the editor renders whitespace characters.": "エディターで空白文字を表示する方法を制御します。",
  Minimap: "ミニマップ",
  "Controls whether the minimap is shown.": "ミニマップを表示するかどうかを制御します。",
  "Indentation Guides": "インデント ガイド",
  "Controls whether the editor renders indent guides.": "エディターでインデント ガイドを表示するかどうかを制御します。",
  "Cursor Blinking": "カーソルの点滅",
  "Controls whether the cursor blinks.": "カーソルを点滅させるかどうかを制御します。",
  "Auto Closing Brackets": "かっこの自動閉じ",
  "Automatically close brackets and quotes.": "かっこと引用符を自動的に閉じます。",
  "Render Line Highlight": "行の強調表示",
  "Highlight the line of the cursor.": "カーソルのある行を強調表示します。",
  "Git Change Indicators": "Git の変更インジケーター",
  "Show added / modified / deleted lines in the gutter.": "追加 / 変更 / 削除された行を余白に表示します。",
  "Code Lens": "CodeLens",
  "Show code lenses extensions provide above their line (languages.registerCodeLensProvider).":
    "拡張機能が提供する CodeLens を対象の行の上に表示します (languages.registerCodeLensProvider)。",
  "Linked Editing": "リンクされた編集",
  "Mirror edits between linked ranges, such as HTML/JSX open and close tags (languages.registerLinkedEditingRangeProvider).":
    "HTML/JSX の開始タグと終了タグなど、リンクされた範囲間で編集を反映します (languages.registerLinkedEditingRangeProvider)。",
  Rulers: "ルーラー",
  "Render vertical rulers after a certain number of monospace characters. Use multiple values for multiple rulers. No rulers are drawn if the list is empty.":
    "特定の等幅文字数の後に垂直ルーラーを表示します。複数のルーラーには複数の値を使用します。一覧が空の場合、ルーラーは表示されません。",
  "Font Ligatures": "フォントの合字",
  "Enables font ligatures (the 'calt' and 'liga' font features) of fonts that have them, such as Cascadia Code or Fira Code.":
    "Cascadia Code や Fira Code など、合字を持つフォントの合字 ('calt' と 'liga' のフォント機能) を有効にします。",
  "Cursor Style": "カーソルのスタイル",
  "Controls the cursor style.": "カーソルのスタイルを制御します。",
  "Smooth Scrolling": "スムーズ スクロール",
  "Controls whether the editor will scroll using an animation (go to line, Page Up / Page Down, revealing a match).":
    "エディターのスクロールにアニメーションを使用するかどうかを制御します (行へ移動、Page Up / Page Down、一致箇所の表示)。",
  "Format On Save": "保存時にフォーマット",
  "Format a file on save (TypeScript, JavaScript, JSON).": "ファイルの保存時にフォーマットします (TypeScript、JavaScript、JSON)。",
  "Format On Type": "入力時にフォーマット",
  "Format while typing, with on-type formatting providers from extensions (trigger characters such as ; or }).":
    "拡張機能の入力時フォーマット プロバイダーを使って、入力中にフォーマットします (; や } などのトリガー文字)。",
  "Auto Save": "自動保存",
  "Controls auto save of editors that have unsaved changes.": "未保存の変更があるエディターの自動保存を制御します。",
  "Auto Save Delay": "自動保存の遅延",
  "Delay in milliseconds after which a file is saved (afterDelay).": "ファイルが保存されるまでの遅延時間 (ミリ秒) (afterDelay)。",
  "Trim Trailing Whitespace": "末尾の空白のトリミング",
  "Trim trailing whitespace when saving a file.": "ファイルの保存時に末尾の空白をトリミングします。",
  "Insert Final Newline": "最終行に改行を挿入",
  "Insert a final newline at the end of the file when saving it.": "ファイルの保存時に、ファイルの末尾に改行を挿入します。",
  Exclude: "除外",
  "Glob patterns of files and folders to hide from the explorer, Quick Open and search, relative to the workspace folder (for example **/.git). Removing a default pattern sets it to false.":
    "エクスプローラー、クイック オープン、検索で非表示にするファイルとフォルダーの glob パターン (ワークスペース フォルダーからの相対パス。例: **/.git)。既定のパターンを削除すると false に設定されます。",
  Associations: "関連付け",
  "Associate files with languages (for example *.extension → html). A pattern with a / matches the whole path, others the file name. These take precedence over the default associations of the installed languages.":
    "ファイルを言語に関連付けます (例: *.extension → html)。/ を含むパターンはパス全体に、それ以外はファイル名に一致します。インストールされている言語の既定の関連付けよりも優先されます。",
  "Glob patterns of files and folders to leave out of search and Quick Open, in addition to those of Files: Exclude (files.exclude).":
    "ファイル: 除外 (files.exclude) のパターンに加えて、検索とクイック オープンから除外するファイルとフォルダーの glob パターン。",
  "Explorer: Auto Reveal": "エクスプローラー: 自動表示",
  "Reveal and select the active file in the explorer.": "アクティブなファイルをエクスプローラーで表示して選択します。",
  Breadcrumbs: "階層リンク",
  "Show breadcrumbs above the editor.": "エディターの上に階層リンクを表示します。",
  "Enable Preview Editors": "プレビュー エディターを有効にする",
  "Single-clicked files open in a preview tab (italic) that the next file replaces.":
    "シングルクリックしたファイルは、次のファイルで置き換えられるプレビュー タブ (斜体) で開きます。",
  "Close Empty Groups": "空のグループを閉じる",
  "Close a split editor group when its last editor closes. When off, the layout stays as it is and the empty group waits for files.":
    "最後のエディターを閉じたときに、分割されたエディター グループを閉じます。オフの場合、レイアウトはそのまま残り、空のグループはファイルを待ちます。",
  "Use Modal": "モーダルを使用",
  "Controls whether editors open in a centered modal overlay. all: every file opens in the modal. some / off: files open in the editor area (Settings, Keyboard Shortcuts and extension details are always dialogs in Lumen).":
    "エディターを中央のモーダル オーバーレイで開くかどうかを制御します。all: すべてのファイルをモーダルで開きます。some / off: ファイルはエディター領域で開きます (Lumen では設定、キーボード ショートカット、拡張機能の詳細は常にダイアログです)。",
  "Welcome: Walkthroughs: Open On Install": "ようこそ: チュートリアル: インストール時に開く",
  "When enabled, an extension's walkthrough will open upon install of the extension.":
    "有効にすると、拡張機能のインストール時にその拡張機能のチュートリアルが開きます。",
  "Color Theme": "配色テーマ",
  "The color theme of the window: Lumen Dark, Lumen Light or a theme from an extension. Also: Preferences: Color Theme (Ctrl+K Ctrl+T).":
    "ウィンドウの配色テーマ: Lumen Dark、Lumen Light、または拡張機能のテーマ。基本設定: 配色テーマ (Ctrl+K Ctrl+T) からも変更できます。",
  Style: "スタイル",
  "modern: the side bars, editor area and panel float as rounded cards, with softer dialogs and controls. legacy: the flat, square look. Also: View > Appearance > Modern Style.":
    "modern: サイド バー、エディター領域、パネルが角の丸いカードとして浮かび、ダイアログやコントロールも柔らかい見た目になります。legacy: フラットで角張った見た目です。表示 > 外観 > モダン スタイル からも変更できます。",
  "File Icon Theme": "ファイル アイコンのテーマ",
  "The file icon theme from an extension (empty uses Lumen's icons). Also: Preferences: File Icon Theme.":
    "拡張機能のファイル アイコンのテーマ (空の場合は Lumen のアイコン)。基本設定: ファイル アイコンのテーマ からも変更できます。",
  "Product Icon Theme": "製品アイコンのテーマ",
  "The product icon theme from an extension (empty uses the default). Also: Preferences: Product Icon Theme.":
    "拡張機能の製品アイコンのテーマ (空の場合は既定)。基本設定: 製品アイコンのテーマ からも変更できます。",
  "Status Bar": "ステータス バー",
  "Controls the visibility of the status bar.": "ステータス バーの表示を制御します。",
  "Activity Bar": "アクティビティ バー",
  "Controls the visibility of the activity bar.": "アクティビティ バーの表示を制御します。",
  "Controls the font size of the terminal.": "ターミナルのフォント サイズを制御します。",
  Scrollback: "スクロールバック",
  "Lines a terminal keeps for scrolling back. Older output is kept as plain text, which uses far less memory: Terminal: Show Full History opens all of it.":
    "ターミナルでスクロールして戻れる行数です。それより古い出力はメモリをあまり使わないプレーン テキストとして保持され、「ターミナル: 全履歴を表示」ですべて開けます。",
  "Default Profile": "既定のプロファイル",
  "Shell used for new terminals: pwsh, powershell, cmd, gitbash, wsl (Windows) or bash, zsh, … Empty uses the first available. Also: Terminal: Select Default Profile.":
    "新しいターミナルで使うシェル: pwsh、powershell、cmd、gitbash、wsl (Windows) または bash、zsh など。空の場合は最初に見つかったものを使います。ターミナル: 既定のプロファイルの選択 からも変更できます。",
  "Update: Mode": "更新: モード",
  "default: check for updates at startup and every few hours, download them in the background and ask to restart. manual: only Help > Check for Updates. none: never check.":
    "default: 起動時と数時間ごとに更新を確認し、バックグラウンドでダウンロードして再起動を求めます。manual: ヘルプ > 更新の確認 のときだけ確認します。none: 確認しません。",
  "Update: Channel": "更新: チャネル",
  "stable: update to releases only. beta: also update to beta pre-releases, which come before a release and may have bugs. Unless set, a beta build of Lumen follows the beta channel.":
    "stable: リリース版にのみ更新します。beta: リリース前のベータ版にも更新します (不具合がある場合があります)。設定しない場合、Lumen のベータ版は beta チャネルに従います。",
  "Display Language": "表示言語",
  "The language of Lumen and of extensions that are translated. auto: the language of the system. Takes effect after the window reloads. Also: Configure Display Language.":
    "Lumen と、翻訳されている拡張機能の言語。auto: システムの言語。ウィンドウの再読み込み後に適用されます。表示言語を構成する からも変更できます。",
  "Zoom Level": "ズーム レベル",
  "Adjust the zoom level of all windows. Each increment above 0 (e.g. 1) or below (e.g. -1) represents zooming 20% larger or smaller. You can also enter decimals to adjust the zoom level with a finer granularity.":
    "すべてのウィンドウのズーム レベルを調整します。0 より上 (例: 1) または下 (例: -1) の増分はそれぞれ、20% 大きいまたは小さいズームを表します。小数点以下を入力して、より細かい粒度でズーム レベルを調整することもできます。",
  "Auto (System Language)": "自動 (システムの言語)",
  "Reload the window to change the display language.": "表示言語を変更するには、ウィンドウを再読み込みしてください。",
  Reload: "再読み込み",
  "Select Display Language": "表示言語を選択",
  "(current)": "(現在)",

  "Blame: Editor Decoration": "Blame: エディターの装飾",
  "Show who last changed the cursor's line, when and why, after the line.": "カーソルのある行を最後に変更した人、日時、理由を行の後ろに表示します。",
  "Blame: Status Bar Item": "Blame: ステータス バー項目",
  "Show who last changed the cursor's line in the status bar.": "カーソルのある行を最後に変更した人をステータス バーに表示します。",
  Autofetch: "自動フェッチ",
  "Fetch from the remotes every 3 minutes, so the status bar shows commits to pull.":
    "3 分ごとにリモートからフェッチし、プルするコミットをステータス バーに表示します。",
};
