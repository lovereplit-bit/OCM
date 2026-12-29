(function(){
  var g=window.OCG;if(!g)return;
  var c=null;try{c=JSON.parse(g.claim()||'null')}catch(e){}
  if(!c)return;
  var oc={};
  c.methods.forEach(function(n){
    oc[n]=function(){return JSON.parse(g.run(c.key,n,JSON.stringify([].slice.call(arguments)))||'{}').v};
  });
  window.OC=oc;
})();
