export const text=t=>String(t??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]))
export function brand(id,size=20){
 const src='/assets/company/'+id+'.svg'
 return '<span class="tile '+id+'" style="--sz:'+size+'px" aria-hidden="true"><img draggable="false" alt="" src="'+src+'"></span>'
}
export const avatar=initials=>'<div class="avatar"><span>'+text(initials)+'</span></div>'
