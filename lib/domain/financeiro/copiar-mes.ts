import { TIPOS_ITEM, type PapelExtra, type TipoItem } from "./tipos";

export type ItemClonavel = {
  tipo: TipoItem;
  nome: string;
  valor: number;
  papel?: PapelExtra | null;
  ordem: number;
  pago: boolean;
  fonteRendaId?: string | null;
  contaAnualId?: string | null;
};

/** Linha de saldo criada ao confirmar a sobra do mês anterior; nunca é copiada adiante. */
export const PREFIXO_SOBRA = "Sobra de ";
export const ehSobraAnterior = (item: { tipo: TipoItem; nome: string }) =>
  item.tipo === "SALDO" && item.nome.startsWith(PREFIXO_SOBRA);

export const TIPOS_COPIA_PADRAO: TipoItem[] = ["SALDO", "EXTRA", "CONTA"];
// Abrir um mês novo usa este padrão: entradas e rendimento do mês anterior entram como previsão.

export const GRUPOS_COPIA: { tipo: TipoItem; rotulo: string; detalhe: string }[] = [
  { tipo: "SALDO", rotulo: "Saldo", detalhe: "Empregos, bicos e outras entradas em dinheiro." },
  { tipo: "EXTRA", rotulo: "Extra", detalhe: "Vale-transporte, vale-alimentação e rendimento. Rendimento reinveste, ou paga conta se apertar." },
  { tipo: "CONTA", rotulo: "Contas fixas", detalhe: "Valores das contas que se repetem." },
  { tipo: "EXTRA_MES", rotulo: "Extra do mês", detalhe: "Gás, ração, água mineral e o que não se repete." },
];

/** Compara nomes ignorando maiúscula, espaço e acento (Água ≈ Agua). */
export const nomeChave = (nome: string) =>
  nome
    .toLowerCase()
    .trim()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");

export type PatchContaFixa =
  | { acao: "criar"; nome: string; valor: number }
  | { acao: "atualizarValor"; nomeDestino: string; valor: number };

export type ContaFixaResumo = { nome: string; valor: number };

export type DiffContasFixas = {
  adicionadas: ContaFixaResumo[];
  removidas: ContaFixaResumo[];
};

/**
 * Diff de contas fixas ao salvar um mês — para cascatear só para meses seguintes.
 * Conta criada só no mês seguinte não é apagada por sync do mês anterior.
 */
export const diffContasFixas = (
  antes: ContaFixaResumo[],
  depois: ContaFixaResumo[],
): DiffContasFixas => {
  const chave = (item: ContaFixaResumo) => nomeChave(item.nome);
  const mapaDepois = new Map(depois.map((item) => [chave(item), item]));
  const mapaAntes = new Map(antes.map((item) => [chave(item), item]));

  const adicionadas: ContaFixaResumo[] = [];
  for (const item of depois) {
    if (mapaAntes.has(chave(item))) continue;
    adicionadas.push({ nome: item.nome, valor: Number(item.valor) || 0 });
  }

  const removidas: ContaFixaResumo[] = [];
  for (const item of antes) {
    if (mapaDepois.has(chave(item))) continue;
    removidas.push({ nome: item.nome, valor: Number(item.valor) || 0 });
  }

  return { adicionadas, removidas };
};

/**
 * Ao abrir o mês: traz do mês anterior o que falta e preenche valor zerado.
 * Não remove linha que só existe neste mês (cadastro a partir daqui).
 */
export const planejarSyncContasFixas = (
  destino: ItemClonavel[],
  origem: ItemClonavel[],
): PatchContaFixa[] => {
  const contasDestino = destino.filter((item) => item.tipo === "CONTA");
  const contasOrigem = origem.filter((item) => item.tipo === "CONTA");
  const patches: PatchContaFixa[] = [];
  const usados = new Set<number>();

  for (const atual of contasDestino) {
    const idx = contasOrigem.findIndex(
      (item, i) => !usados.has(i) && nomeChave(item.nome) === nomeChave(atual.nome),
    );
    if (idx < 0) continue;
    usados.add(idx);
    const de = contasOrigem[idx];
    const valorAtual = Number(atual.valor) || 0;
    const valorOrigem = Number(de.valor) || 0;
    if (valorAtual < 0.005 && valorOrigem >= 0.005) {
      patches.push({ acao: "atualizarValor", nomeDestino: atual.nome, valor: valorOrigem });
    }
  }

  for (let i = 0; i < contasOrigem.length; i += 1) {
    if (usados.has(i)) continue;
    const item = contasOrigem[i];
    if (!item) continue;
    patches.push({
      acao: "criar",
      nome: item.nome,
      valor: Number(item.valor) || 0,
    });
  }

  return patches;
};

export const tiposCopiaValidos = (tipos: unknown): TipoItem[] => {
  if (!Array.isArray(tipos)) return [...TIPOS_COPIA_PADRAO];
  return TIPOS_ITEM.filter((tipo) => tipos.includes(tipo));
};

export const clonarItensParaNovoMes = (
  origem: ItemClonavel[],
  copiarValoresDe: TipoItem[] = ["CONTA"],
): ItemClonavel[] => {
  const tipos = new Set(copiarValoresDe);
  return origem
    .filter((item) => item.tipo !== "ANUAL" && !ehSobraAnterior(item))
    .map((item, ordem) => ({
      tipo: item.tipo,
      nome: item.nome,
      valor: tipos.has(item.tipo) ? Number(item.valor) || 0 : 0,
      papel: item.papel ?? null,
      ordem: item.ordem ?? ordem,
      pago: false,
      fonteRendaId: item.fonteRendaId ?? null,
      contaAnualId: null,
    }));
};

export const aplicarValoresDoMesAnterior = (
  destino: ItemClonavel[],
  origem: ItemClonavel[],
  copiarValoresDe: TipoItem[],
): ItemClonavel[] => {
  if (copiarValoresDe.length === 0) return destino.map((item, ordem) => ({ ...item, ordem }));

  origem = origem.filter((item) => !ehSobraAnterior(item));
  const tipos = new Set(copiarValoresDe);
  const resultado: ItemClonavel[] = destino.filter((item) => !tipos.has(item.tipo));

  for (const tipo of TIPOS_ITEM) {
    if (!tipos.has(tipo)) continue;
    const doDestino = destino.filter((item) => item.tipo === tipo);
    const daOrigem = origem.filter((item) => item.tipo === tipo);
    const usados = new Set<number>();

    for (const atual of doDestino) {
      const idx = daOrigem.findIndex(
        (item, i) => !usados.has(i) && nomeChave(item.nome) === nomeChave(atual.nome),
      );
      if (idx >= 0) {
        usados.add(idx);
        const copiado = daOrigem[idx];
        resultado.push({
          ...atual,
          valor: Number(copiado.valor) || 0,
          papel: tipo === "EXTRA" ? (copiado.papel ?? atual.papel ?? null) : atual.papel,
          fonteRendaId: atual.fonteRendaId ?? copiado.fonteRendaId ?? null,
        });
      } else {
        resultado.push(atual);
      }
    }

    daOrigem.forEach((item, i) => {
      if (usados.has(i)) return;
      resultado.push({
        tipo: item.tipo,
        nome: item.nome,
        valor: Number(item.valor) || 0,
        papel: item.papel ?? null,
        ordem: resultado.length,
        pago: false,
        fonteRendaId: item.fonteRendaId ?? null,
      });
    });
  }

  return resultado.map((item, ordem) => ({ ...item, ordem }));
};
