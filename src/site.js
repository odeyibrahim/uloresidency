(function(){var v=null;try{v=localStorage.getItem('ulo_dark')}catch(e){}
if(v==='1'||(v===null&&matchMedia('(prefers-color-scheme:dark)').matches))document.body.classList.add('dark');
var b=document.getElementById('dark');if(b)b.onclick=function(){var d=document.body.classList.toggle('dark');try{localStorage.setItem('ulo_dark',d?'1':'0')}catch(e){}}})();
