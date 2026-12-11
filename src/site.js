(function(){var d=document,b=d.body,$=function(i){return d.getElementById(i)};
function menu(on){$('menu').classList.toggle('open',on);$('menu').setAttribute('aria-hidden',!on);b.classList.toggle('locked',on)}
$('burger').onclick=function(){menu(true)};$('mclose').onclick=function(){menu(false)};$('yr').textContent=new Date().getFullYear()})();
