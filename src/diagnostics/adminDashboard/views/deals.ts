// Pipeline: a read-only table of every deal — status, closing date vs today, activity staleness,
// and earnest/price on file. Rows whose status looks obsolete (active but closing past / long idle)
// are flagged so a stale pipeline is visible at a glance instead of only through Maria's answers.

export const DEALS_CSS = `
.deals-wrap{overflow-x:auto}
table.deals{width:100%;border-collapse:collapse;font-size:.82rem}
table.deals th,table.deals td{padding:.4rem .55rem;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}
table.deals th{color:var(--mut);font-weight:600;position:sticky;top:0;background:var(--bg)}
table.deals tr.stale td{background:color-mix(in srgb, var(--err) 12%, transparent)}
table.deals .past{color:var(--err);font-weight:600}
table.deals .future{color:var(--mut)}
table.deals .st{font-weight:600}
table.deals .num{text-align:right;font-variant-numeric:tabular-nums}
.deals-sum{color:var(--mut);font-size:.8rem;margin:.2rem 0 .6rem}
`;

export const DEALS_HTML = `
<h2 class="vh">Pipeline</h2>
<div class="deals-sum" id="deals-sum"></div>
<div class="deals-wrap"><table class="deals" id="deals-table"><tbody><tr><td class="empty">loading…</td></tr></tbody></table></div>
`;

export const DEALS_JS = `
(function(){
  var M = window.MD;
  function money(n){ return (n==null) ? '' : '$'+Math.round(n).toLocaleString('en-US'); }
  function delta(s){
    if(!s) return '';
    var cls = /past/.test(s) ? 'past' : 'future';
    return ' <span class="'+cls+'">('+M.esc(s)+')</span>';
  }
  function render(j){
    var deals = j.deals||[];
    var fp = deals.map(function(d){ return d.id+d.status+(d.closingDelta||'')+(d.activityAge||'')+d.looksStale; }).join(',');
    M.renderIf('deals:table', fp, function(){
      var body = document.getElementById('deals-table').querySelector('tbody');
      if(!deals.length){ body.innerHTML = '<tr><td class="empty">no deals on record</td></tr>'; return; }
      var head = '<tr><th>address</th><th>handle</th><th>status</th><th>closing</th><th>last activity</th><th class="num">earnest</th><th class="num">price</th></tr>';
      var rows = deals.map(function(d){
        var closing = d.closingDate ? (M.esc(d.closingDate.slice(0,10))+delta(d.closingDelta)) : '\\u2014';
        var act = d.activityAge ? M.esc(d.activityAge) : (d.hasFacts?'\\u2014':'never');
        return '<tr class="'+(d.looksStale?'stale':'')+'">'
          + '<td>'+M.esc(d.address)+'</td>'
          + '<td>'+M.esc(d.handle)+'</td>'
          + '<td class="st">'+M.esc(d.status)+'</td>'
          + '<td>'+closing+'</td>'
          + '<td>'+act+'</td>'
          + '<td class="num">'+money(d.earnest)+'</td>'
          + '<td class="num">'+money(d.price)+'</td>'
          + '</tr>';
      }).join('');
      body.innerHTML = head + rows;
    });
    var stale = deals.filter(function(d){ return d.looksStale; }).length;
    document.getElementById('deals-sum').textContent = deals.length+' deal'+(deals.length===1?'':'s')+' \\u00B7 '+stale+' look stale';
    M.ui.setPill(deals.length+' deals', null);
  }
  function load(){
    M.api.latest('deals', '/dashboard/api/deals').then(function(j){
      M.api.pollOk(j);
      render(j);
    }).catch(function(err){
      if (M.api.isStale(err)) return;
      M.api.pollFail();
      document.getElementById('deals-table').querySelector('tbody').innerHTML = '<tr><td class="errpanel">couldn\\u2019t load pipeline<br><button onclick="MD.views.deals.tick()">retry</button></td></tr>';
    });
  }
  M.views.deals = {
    tickEvery: 30000,
    enter: function(){ this._lastTick = M.now(); load(); },
    leave: function(){ M.api.bump('deals'); },
    tick: load
  };
})();
`;
