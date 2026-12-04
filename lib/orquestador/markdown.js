// Planes, criterios e investigaciones de los agentes en Markdown, para la página y para los prompts siguientes.

function describirVerificacion(c) {
  if (c.tipo !== 'automatica') return `manual: ${c.como_verificar}`;
  switch (c.accion) {
    case 'existe': return `automática: existe ${c.archivo}`;
    case 'contiene': return `automática: ${c.archivo} contiene "${c.texto}"`;
    case 'no_contiene': return `automática: ${c.archivo} no contiene "${c.texto}"`;
    case 'comando': return `automática: \`${c.comando}\`${c.esperado ? ` debe mostrar "${c.esperado}"` : ' debe terminar sin error'}`;
    case 'casos': {
      let nombres = '';
      try { nombres = JSON.parse(c.casos).map((x) => x.nombre).filter(Boolean).join('; '); } catch { /* se informa al verificar */ }
      return `automática: casos con números en ${c.archivo}${nombres ? ` (${nombres})` : ''}`;
    }
    default: return `automática: ${c.accion}`;
  }
}

function criteriosMarkdown(listaCriterios) {
  return listaCriterios.map((c, i) => `${i + 1}. ${c.descripcion}\n   Verificación ${describirVerificacion(c)}`).join('\n') || '(ninguno)';
}

const NOMBRE_ENFOQUE = {
  modificar_existente: 'modificar lo que ya existe',
  extender_existente: 'extender lo que ya existe',
  crear_nuevo: 'crear algo nuevo',
  mixto: 'extender lo existente y crear algo nuevo',
};
const NOMBRE_RELACION = {
  es_lo_que_se_pide: 'ya es lo que se pide: hay que modificarlo',
  se_puede_extender: 'se puede extender para esto',
  relacionado: 'relacionado (ejemplo o fuente de datos)',
  no_sirve: 'no sirve para esto',
};

function enfoqueMarkdown(enfoque) {
  if (!enfoque) return '';
  const lineas = [`**Enfoque: ${NOMBRE_ENFOQUE[enfoque.tipo] || enfoque.tipo}.** ${enfoque.explicacion}`];
  if (enfoque.reutiliza.length) lineas.push(`Reutiliza o modifica: ${enfoque.reutiliza.join('; ')}`);
  if (enfoque.nuevos.length) lineas.push(`Crea nuevo: ${enfoque.nuevos.map((n) => `${n.que} (porque ${n.por_que})`).join('; ')}`);
  return lineas.join('\n');
}

// Los planes de versiones anteriores del panel no traen esta parte.
function negocioMarkdown(n) {
  if (!n) return '';
  const lineas = [`**Para el negocio:** ${n.objetivo}`, `**A quién y qué flujo afecta:** ${n.afecta}`];
  if ((n.reglas || []).length) lineas.push('**Reglas del negocio que debe respetar:**', ...n.reglas.map((r) => `- ${r}`));
  if (String(n.recomendacion || '').trim()) lineas.push(`**Recomendación para el negocio:** ${n.recomendacion}`);
  return lineas.join('\n');
}

function planMarkdown(plan) {
  if (!plan) return '';
  const pasos = plan.pasos.map((p, i) =>
    `${i + 1}. **${p.titulo}**\n   ${p.descripcion.replace(/\n/g, '\n   ')}\n   Archivos: ${p.archivos.join(', ') || '(no indicados)'}`);
  const partes = [plan.resumen, ''];
  if (plan.enfoque) partes.push(enfoqueMarkdown(plan.enfoque), '');
  if (plan.negocio) partes.push(negocioMarkdown(plan.negocio), '');
  return [...partes, ...pasos, '', '### Criterios de aceptación', criteriosMarkdown(plan.criterios)].join('\n');
}

function investigacionMarkdown(inv) {
  const partes = [`**Resumen:** ${inv.resumen}`];
  if (inv.interpretacion) partes.push('', `**Qué pide, en términos del sistema:** ${inv.interpretacion}`);
  if (inv.tipo_de_cambio) partes.push(`**Tipo de cambio que sugiere la investigación:** ${NOMBRE_ENFOQUE[inv.tipo_de_cambio] || inv.tipo_de_cambio}`);
  if ((inv.existente || []).length) {
    partes.push('', '**Lo que ya existe y se relaciona con el pedido:**',
      ...inv.existente.map((e) => `- ${e.que} — ${NOMBRE_RELACION[e.relacion] || e.relacion}. Dónde: ${e.donde}. ${e.nota}`));
  }
  if ((inv.terminos || []).length) {
    partes.push('', '**Palabras del cliente → nombres en el sistema:**', ...inv.terminos.map((x) => `- «${x.cliente}» = ${x.sistema}`));
  }
  partes.push('', '**Archivos relevantes:**', ...inv.archivos.map((a) => `- ${a.ruta}: ${a.motivo}`), '', inv.notas);
  if (inv.dudas.length) partes.push('', '**Dudas:**', ...inv.dudas.map((d) => `- ${d}`));
  return partes.join('\n');
}

module.exports = {
  describirVerificacion, criteriosMarkdown, NOMBRE_ENFOQUE, NOMBRE_RELACION, enfoqueMarkdown, negocioMarkdown,
  planMarkdown, investigacionMarkdown,
};
