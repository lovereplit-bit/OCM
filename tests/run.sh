#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export UITEST_DIR="$(mktemp -d)"; export SHOTS="${SHOTS:-$UITEST_DIR}"
cp -r "$ROOT/app/src/main/assets/ui/." "$UITEST_DIR/"
cd "$UITEST_DIR"; mkdir -p vendor icons/files
sed -i 's|<head>|<head><link rel="icon" href="data:,">|' index.html
echo 'window.DOMPurify={sanitize:s=>s};' > vendor/purify.js
cat > vendor/marked.js <<'JS'
(function(){const e=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
window.marked={parse:t=>{let o=e(t);o=o.replace(/```(\w*)\n([\s\S]*?)```/g,(m,l,c)=>'<pre><code class="language-'+l+'">'+c+'</code></pre>');o=o.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');return '<p>'+o+'</p>'}}})();
JS
echo "window.hljs={getLanguage:()=>false,highlightElement(){},highlight:(t)=>({value:String(t)})};" > vendor/hljs.js
echo "window.Terminal=class{constructor(){this.cols=80;this.rows=24}open(){}loadAddon(){}onData(f){}onResize(){}write(d){window.__termOut=(window.__termOut||'')+(typeof d==='string'?d:'')}reset(){}focus(){}};" > vendor/xterm.js
echo "window.FitAddon={FitAddon:class{fit(){}}};" > vendor/addon-fit.js
: > vendor/xterm.css; echo '["python","folder","document","markdown"]' > icons/files/index.json
python3 "$ROOT/tests/imggen_e2e.py"
python3 "$ROOT/tests/snow_e2e.py"
python3 "$ROOT/tests/e2e.py"
