// Focus the field that needs attention, without stealing focus from a restored step.
if (!document.activeElement || document.activeElement === document.body) {
  const field = document.querySelector('main [aria-invalid="true"]') ||
    document.querySelector('main input:not([type="hidden"],[type="radio"],[type="checkbox"],[disabled]), main textarea, main select');
  field?.focus({ preventScroll: true });
}

// The form, sign-up switch and provider choices also work with scripts disabled.
(()=>{
 const q=selector=>document.querySelector(selector);
 const reveal=q('[data-show]');
 if(reveal){
  reveal.hidden=false;
  reveal.addEventListener('click',()=>{
   const field=q('#password');
   field.type=field.type==='password'?'text':'password';
   reveal.setAttribute('aria-pressed',String(field.type==='text'));
  });
 }
 const picker=q('#ad-language');
 if(picker){
   const pairs=[
    ['Terms','Términos'],['Privacy','Privacidad'],['Cookies','Cookies'],
    ['Sign in to Admetos','Inicia sesión en Admetos'],['Create your account','Crea tu cuenta'],
    ['Sign up','Regístrate'],['Sign in','Inicia sesión'],['Email','Correo electrónico'],
    ['Use your password','Usa tu contraseña'],['Continue with Google','Continúa con Google'],
    ['or','o'],['Email me a code','Enviarme un código'],['Don’t have an account?','¿No tienes cuenta?'],
    ['Already have an account?','¿Ya tienes cuenta?'],['Trouble signing in?','¿Problemas para entrar?'],
    ['Check your spam folder or','Revisa el correo no deseado o'],['reset your password','restablece tu contraseña']
   ];
   const entries=[];
   for(const el of document.querySelectorAll('[data-copy],main label,main button[type=submit]')){
    const pair=pairs.find(p=>p[0]===el.textContent.trim());
    if(pair&&!el.children.length)entries.push([el,pair]);
   }
   picker.addEventListener('change',()=>{
    const es=picker.value==='es';
    document.documentElement.lang=es?'es':'en';
    for(const [el,pair] of entries)el.textContent=pair[es?1:0];
   });
   picker.parentElement.hidden=false;
 }
})();
