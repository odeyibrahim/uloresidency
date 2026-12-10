(function(){var d=document,b=d.body,$=function(i){return d.getElementById(i)};
try{if(localStorage.getItem('ulo_dark')==='1')b.classList.add('dark')}catch(e){}
$('dark').onclick=function(){var on=b.classList.toggle('dark');try{localStorage.setItem('ulo_dark',on?'1':'0')}catch(e){}};
function menu(on){$('menu').classList.toggle('open',on);$('menu').setAttribute('aria-hidden',!on);b.classList.toggle('locked',on)}
$('burger').onclick=function(){menu(true)};$('mclose').onclick=function(){menu(false)};$('yr').textContent=new Date().getFullYear()})();
