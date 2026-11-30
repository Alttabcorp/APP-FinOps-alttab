import type { TipoRenda } from "./renda";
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

/**
 * Como cada ganho se comporta ao abrir/cascatear mês:
 * - salario: estrutura + valor se repetem; add/remove propaga
 * - pontual (bico/venda): não vai para o próximo mês
 * - vale (VA/VT): estrutura se repete com valor 0; add/remove propaga
 * - outro: segue a regra genérica do tipo de item
 */
export type RegraCopiaGanho = "salario" | "pontual" | "vale" | "outro";

export const regraCopiaGanho = (
  item: Pick<ItemClonavel, "tipo" | "papel" | "fonteRendaId">,
  tipoFonte?: TipoRenda | null,
): RegraCopiaGanho => {
  if (item.tipo === "SALDO") {
    if (tipoFonte === "BICO" || tipoFonte === "VENDA") return "pontual";
    return "salario";
  }
  if (item.tipo === "EXTRA") {
    if (item.papel === "VALE_ALIMENTACAO" || item.papel === "VALE_TRANSPORTE") return "vale";
    return "outro";
  }
  return "outro";
};

export const tipoFonteDoItem = (
  item: Pick<ItemClonavel, "fonteRendaId">,
  tipoPorFonteId?: Record<string, TipoRenda>,
): TipoRenda | null => {
  if (!item.fonteRendaId || !tipoPorFonteId) return null;
  return tipoPorFonteId[item.fonteRendaId] ?? null;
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

export type GanhoRecorrenteResumo = {
  nome: string;
  valor: number;
  tipo: TipoItem;
  papel: PapelExtra | null;
  fonteRendaId: string | null;
  regra: "salario" | "vale";
};

export const chaveGanhoRecorrente = (item: Pick<GanhoRecorrenteResumo, "tipo" | "papel" | "nome">) =>
  `${item.tipo}:${item.papel ?? ""}:${nomeChave(item.nome)}`;

export const diffGanhosRecorrentes = (
  antes: GanhoRecorrenteResumo[],
  depois: GanhoRecorrenteResumo[],
): { adicionadas: GanhoRecorrenteResumo[]; removidas: GanhoRecorrenteResumo[] } => {
  const mapaDepois = new Map(depois.map((item) => [chaveGanhoRecorrente(item), item]));
  const mapaAntes = new Map(antes.map((item) => [chaveGanhoRecorrente(item), item]));

  const adicionadas: GanhoRecorrenteResumo[] = [];
  for (const item of depois) {
    if (mapaAntes.has(chaveGanhoRecorrente(item))) continue;
    adicionadas.push(item);
  }

  const removidas: GanhoRecorrenteResumo[] = [];
  for (const item of antes) {
    if (mapaDepois.has(chaveGanhoRecorrente(item))) continue;
    removidas.push(item);
  }

  return { adicionadas, removidas };
};

/** Valor ao clonar: salário copia; vale sempre 0; pontual não chega aqui. */
const valorAoClonarGanho = (
  item: ItemClonavel,
  regra: RegraCopiaGanho,
  copiarValorDoTipo: boolean,
): number => {
  if (regra === "vale") return 0;
  if (regra === "salario") return copiarValorDoTipo ? Number(item.valor) || 0 : 0;
  return copiarValorDoTipo ? Number(item.valor) || 0 : 0;
};

export const clonarItensParaNovoMes = (
  origem: ItemClonavel[],
  copiarValoresDe: TipoItem[] = ["CONTA"],
  tipoPorFonteId?: Record<string, TipoRenda>,
): ItemClonavel[] => {
  const tipos = new Set(copiarValoresDe);
  return origem
    .filter((item) => item.tipo !== "ANUAL" && !ehSobraAnterior(item))
    .filter((item) => {
      const regra = regraCopiaGanho(item, tipoFonteDoItem(item, tipoPorFonteId));
      return regra !== "pontual";
    })
    .map((item, ordem) => {
      const regra = regraCopiaGanho(item, tipoFonteDoItem(item, tipoPorFonteId));
      return {
        tipo: item.tipo,
        nome: item.nome,
        valor: valorAoClonarGanho(item, regra, tipos.has(item.tipo)),
        papel: item.papel ?? null,
        ordem: item.ordem ?? ordem,
        pago: false,
        fonteRendaId: item.fonteRendaId ?? null,
        contaAnualId: null,
      };
    });
};

export const aplicarValoresDoMesAnterior = (
  destino: ItemClonavel[],
  origem: ItemClonavel[],
  copiarValoresDe: TipoItem[],
  tipoPorFonteId?: Record<string, TipoRenda>,
): ItemClonavel[] => {
  if (copiarValoresDe.length === 0) return destino.map((item, ordem) => ({ ...item, ordem }));

  origem = origem.filter((item) => !ehSobraAnterior(item));
  const tipos = new Set(copiarValoresDe);
  const resultado: ItemClonavel[] = destino.filter((item) => !tipos.has(item.tipo));

  for (const tipo of TIPOS_ITEM) {
    if (!tipos.has(tipo)) continue;
    const doDestino = destino.filter((item) => item.tipo === tipo);
    const daOrigem = origem.filter((item) => {
      if (item.tipo !== tipo) return false;
      return regraCopiaGanho(item, tipoFonteDoItem(item, tipoPorFonteId)) !== "pontual";
    });
    const usados = new Set<number>();

    for (const atual of doDestino) {
      const idx = daOrigem.findIndex(
        (item, i) => !usados.has(i) && nomeChave(item.nome) === nomeChave(atual.nome),
      );
      if (idx >= 0) {
        usados.add(idx);
        const copiado = daOrigem[idx];
        const regra = regraCopiaGanho(copiado, tipoFonteDoItem(copiado, tipoPorFonteId));
        resultado.push({
          ...atual,
          valor: regra === "vale" ? 0 : Number(copiado.valor) || 0,
          papel: tipo === "EXTRA" ? (copiado.papel ?? atual.papel ?? null) : atual.papel,
          fonteRendaId: atual.fonteRendaId ?? copiado.fonteRendaId ?? null,
        });
      } else {
        resultado.push(atual);
      }
    }

    daOrigem.forEach((item, i) => {
      if (usados.has(i)) return;
      const regra = regraCopiaGanho(item, tipoFonteDoItem(item, tipoPorFonteId));
      resultado.push({
        tipo: item.tipo,
        nome: item.nome,
        valor: regra === "vale" ? 0 : Number(item.valor) || 0,
        papel: item.papel ?? null,
        ordem: resultado.length,
        pago: false,
        fonteRendaId: item.fonteRendaId ?? null,
      });
    });
  }

  return resultado.map((item, ordem) => ({ ...item, ordem }));
};

/** Extrai salário e vales (recorrentes) para diff/cascade. */
export const ganhosRecorrentesDe = (
  itens: Array<Pick<ItemClonavel, "tipo" | "nome" | "valor" | "papel" | "fonteRendaId">>,
  tipoPorFonteId?: Record<string, TipoRenda>,
): GanhoRecorrenteResumo[] => {
  const resultado: GanhoRecorrenteResumo[] = [];
  for (const item of itens) {
    const regra = regraCopiaGanho(item, tipoFonteDoItem(item, tipoPorFonteId));
    if (regra !== "salario" && regra !== "vale") continue;
    if (ehSobraAnterior({ tipo: item.tipo, nome: item.nome })) continue;
    resultado.push({
      nome: item.nome.trim() || "Sem nome",
      valor: Number(item.valor) || 0,
      tipo: item.tipo,
      papel: item.papel ?? null,
      fonteRendaId: item.fonteRendaId ?? null,
      regra,
    });
  }
  return resultado;
};

export const mapaTipoPorFonteDeItens = (
  itens: Array<{ fonteRendaId?: string | null; fonteRenda?: { tipo: TipoRenda } | null }>,
): Record<string, TipoRenda> => {
  const mapa: Record<string, TipoRenda> = {};
  for (const item of itens) {
    if (item.fonteRendaId && item.fonteRenda?.tipo) {
      mapa[item.fonteRendaId] = item.fonteRenda.tipo;
    }
  }
  return mapa;
};
