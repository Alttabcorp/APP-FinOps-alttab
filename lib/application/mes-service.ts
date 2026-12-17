import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { registrarTransacao } from "@/lib/application/transacao-service";
import { progressoPagamento } from "@/lib/application/checklist";
import {
  calcularMesPersistido,
  incluirItensComFonte,
  mesParaDto,
  type MesComItens,
  type MesDTO,
} from "@/lib/application/mes-mapper";
import { avancarCompetencia, formatarNomeMes, isCompetencia } from "@/lib/domain/financeiro/competencia";
import {
  aplicarValoresDoMesAnterior,
  chaveGanhoRecorrente,
  clonarItensParaNovoMes,
  diffContasFixas,
  diffGanhosRecorrentes,
  ganhosRecorrentesDe,
  mapaTipoPorFonteDeItens,
  nomeChave,
  planejarSyncContasFixas,
  PREFIXO_SOBRA,
  tiposCopiaValidos,
  TIPOS_COPIA_PADRAO,
  type ContaFixaResumo,
  type GanhoRecorrenteResumo,
  type ItemClonavel,
} from "@/lib/domain/financeiro/copiar-mes";
import type { TipoRenda } from "@/lib/domain/financeiro/renda";
import { listarComprasCartao, listarRecorrentesCartao } from "@/lib/application/cartao-service";
import { listarEmprestimosMeta } from "@/lib/application/emprestimo-meta-service";
import { somarDevolucao } from "@/lib/domain/financeiro/emprestimo-meta";
import { sincronizarContasAnuaisDoMes } from "@/lib/application/anual-service";
import { obterPreferenciaCasa, sincronizarRendasDoMes } from "@/lib/application/renda-service";
import { faturaDoMes, somarRecorrentes } from "@/lib/domain/financeiro/cartao";
import { itensPadrao } from "@/lib/domain/financeiro/padroes";
import type { TipoItem } from "@/lib/domain/financeiro/tipos";

const incluirItens = incluirItensComFonte;

const ERRO_MES_FECHADO = "Este mês está fechado. Reabra para editar.";

const mesVazio = (competencia: string): Prisma.MesFinanceiroCreateInput => ({
  competencia,
  alttabReal: 0,
  itens: {
    create: itensPadrao().map((item, ordem) => ({
      tipo: item.tipo,
      nome: item.nome,
      valor: item.valor,
      papel: item.papel ?? null,
      ordem,
    })),
  },
});

const itemParaCreate = (item: ItemClonavel, ordem: number): Prisma.ItemFinanceiroCreateWithoutMesInput => ({
  tipo: item.tipo,
  nome: item.nome,
  valor: item.valor,
  papel: item.papel ?? null,
  ordem: item.ordem ?? ordem,
  pago: false,
  ...(item.fonteRendaId ? { fonteRenda: { connect: { id: item.fonteRendaId } } } : {}),
});

/**
 * Próximo mês a partir do atual:
 * - copia valores só dos tipos escolhidos (padrão: SALDO, EXTRA, CONTA);
 * - EXTRA_MES e demais ficam com valor 0;
 * - feira/cartão avulso/gasolina/fundo/poupança zerados (defaults);
 * - alttab volta a 100;
 * - parcelas do cartão não são clonadas: CompraCartao é global e avança por competência.
 */
const clonarMes = (
  origem: MesComItens,
  competencia: string,
  copiarValoresDe: TipoItem[],
): Prisma.MesFinanceiroCreateInput => {
  const tipoPorFonteId = mapaTipoPorFonteDeItens(origem.itens);
  return {
    competencia,
    feiraReal: 0,
    cartaoReal: 0,
    gasolinaReal: 0,
    fundoReal: 0,
    poupancaReal: 0,
    reservaReal: 0,
    metaReal: 0,
    poupancaEditado: false,
    poupancaDepositado: false,
    fundoDepositado: false,
    alttabDepositado: false,
    reservaDepositado: false,
    metaDepositado: false,
    cartaoPago: false,
    sobraAnteriorConfirmada: false,
    alttabReal: 0,
    fundoEditado: false,
    alttabEditado: false,
    reservaEditado: false,
    metaEditado: false,
    fechado: false,
    fechadoEm: null,
    itens: {
      create: clonarItensParaNovoMes(
        origem.itens.map((item) => ({
          tipo: item.tipo,
          nome: item.nome,
          valor: Number(item.valor),
          papel: item.papel,
          ordem: item.ordem,
          pago: item.pago,
          fonteRendaId: item.fonteRendaId,
        })),
        copiarValoresDe,
        tipoPorFonteId,
      ).map(itemParaCreate),
    },
  };
};

export const buscarMes = async (competencia: string): Promise<MesComItens | null> => {
  if (!isCompetencia(competencia)) return null;
  return prisma.mesFinanceiro.findUnique({
    where: { competencia },
    include: incluirItens,
  });
};

export const obterOuCriarMes = async (competencia: string): Promise<MesComItens> => {
  if (!isCompetencia(competencia)) {
    throw new Error("Competência inválida. Use o formato AAAA-MM.");
  }

  const existente = await prisma.mesFinanceiro.findUnique({
    where: { competencia },
    include: incluirItens,
  });
  if (existente) {
    return (await sincronizarFolhaDoMes(existente.id)) ?? existente;
  }

  const anterior = await prisma.mesFinanceiro.findFirst({
    where: { competencia: { lt: competencia } },
    orderBy: { competencia: "desc" },
    include: incluirItens,
  });

  const criado = await prisma.mesFinanceiro.create({
    data: anterior ? clonarMes(anterior, competencia, TIPOS_COPIA_PADRAO) : mesVazio(competencia),
    include: incluirItens,
  });
  // Com mês anterior: clone já trouxe salário/vale; não recriar fontes removidas.
  // Sem anterior: inclui rendas padrão. Bico/venda zerados sempre via sync pontual.
  return (
    (await sincronizarFolhaDoMes(criado.id, { incluirNovasRendas: !anterior })) ?? criado
  );
};

/** Contas fixas do mês anterior entram no mês aberto (faltando ou com valor zerado). */
const sincronizarContasFixasDoMes = async (mesId: string): Promise<MesComItens | null> => {
  const mes = await prisma.mesFinanceiro.findUnique({
    where: { id: mesId },
    include: incluirItens,
  });
  if (!mes || mes.fechado) return mes;

  const anterior = await prisma.mesFinanceiro.findFirst({
    where: { competencia: { lt: mes.competencia } },
    orderBy: { competencia: "desc" },
    include: incluirItens,
  });
  if (!anterior) return mes;

  const paraItem = (item: MesComItens["itens"][number]): ItemClonavel => ({
    tipo: item.tipo,
    nome: item.nome,
    valor: Number(item.valor),
    papel: item.papel,
    ordem: item.ordem,
    pago: item.pago,
    fonteRendaId: item.fonteRendaId,
    contaAnualId: item.contaAnualId,
  });

  const patches = planejarSyncContasFixas(mes.itens.map(paraItem), anterior.itens.map(paraItem));
  if (patches.length === 0) return mes;

  await prisma.$transaction(async (tx) => {
    for (const patch of patches) {
      if (patch.acao === "atualizarValor") {
        await tx.itemFinanceiro.updateMany({
          where: { mesId, tipo: "CONTA", nome: patch.nomeDestino },
          data: { valor: patch.valor },
        });
        continue;
      }
      const ultimo = await tx.itemFinanceiro.aggregate({
        where: { mesId },
        _max: { ordem: true },
      });
      await tx.itemFinanceiro.create({
        data: {
          mesId,
          tipo: "CONTA",
          nome: patch.nome,
          valor: patch.valor,
          pago: false,
          ordem: (ultimo._max.ordem ?? -1) + 1,
        },
      });
    }
  });

  return prisma.mesFinanceiro.findUnique({
    where: { id: mesId },
    include: incluirItens,
  });
};

const sincronizarFolhaDoMes = async (
  mesId: string,
  opcoes: { incluirNovasRendas?: boolean } = {},
) => {
  const comRendas = await sincronizarRendasDoMes(mesId, { incluirNovas: opcoes.incluirNovasRendas });
  if (!comRendas) return comRendas;
  const comAnuais = await sincronizarContasAnuaisDoMes(comRendas.id);
  if (!comAnuais) return comAnuais;
  return sincronizarContasFixasDoMes(comAnuais.id);
};

const garantirMesAberto = (mes: { fechado: boolean }) => {
  if (mes.fechado) throw new Error(ERRO_MES_FECHADO);
};

const CAMPOS_DEPOSITO_MES = {
  poupanca: "poupancaDepositado",
  reserva: "reservaDepositado",
  fundo: "fundoDepositado",
  alttab: "alttabDepositado",
  meta: "metaDepositado",
  cartao: "cartaoPago",
} as const;

const CAMPOS_CREDITO_MES = {
  poupanca: "poupancaCreditado",
  reserva: "reservaCreditado",
  fundo: "fundoCreditado",
  alttab: "alttabCreditado",
  meta: "metaCreditado",
} as const;

const ROTULO_DEPOSITO = {
  poupanca: "poupança",
  reserva: "reserva de emergência",
  fundo: "fundo imobiliário",
  alttab: "Alttab",
  meta: "objetivo",
} as const;

const contaDoDeposito = async (tx: Prisma.TransactionClient, campo: keyof typeof CAMPOS_CREDITO_MES) => {
  const contas = await tx.contaBancaria.findMany({ orderBy: [{ ordem: "asc" }, { criadoEm: "asc" }] });
  const porFinalidade = (finalidade: string) => contas.find((conta) => conta.finalidade === finalidade) ?? null;
  if (campo === "poupanca") return contas.find((conta) => conta.recebePoupanca) ?? porFinalidade("POUPANCA");
  if (campo === "reserva") return porFinalidade("RESERVA");
  if (campo === "fundo") return porFinalidade("INVESTIMENTO");
  if (campo === "alttab") return porFinalidade("EMPRESA");
  return porFinalidade("META");
};

/**
 * Marca o depósito como feito e credita o valor no saldo da conta de destino.
 * Ao desmarcar, devolve exatamente o que foi creditado.
 */
/** Grava o valor conferido da fatura. Nulo volta a usar a soma dos lançamentos. */
export const salvarFaturaInformada = async (competencia: string, valor: number | null) => {
  if (!isCompetencia(competencia)) throw new Error("Competência inválida. Use o formato AAAA-MM.");
  const mes = await buscarMes(competencia);
  if (!mes) throw new Error("Mês não encontrado.");
  garantirMesAberto(mes);
  const informada =
    valor == null || !Number.isFinite(valor) ? null : Math.max(0, Math.round(valor * 100) / 100);
  return prisma.mesFinanceiro.update({
    where: { id: mes.id },
    data: { faturaInformada: informada },
    include: incluirItens,
  });
};

export const marcarDeposito = async (
  competencia: string,
  campo: keyof typeof CAMPOS_DEPOSITO_MES,
  depositado: boolean,
  valor = 0,
) => {
  const mes = await buscarMes(competencia);
  if (!mes) throw new Error("Mês não encontrado.");
  garantirMesAberto(mes);
  const flag = { [CAMPOS_DEPOSITO_MES[campo]]: Boolean(depositado) };

  if (campo === "cartao") {
    return prisma.mesFinanceiro.update({ where: { id: mes.id }, data: flag });
  }

  return prisma.$transaction(async (tx) => {
    const colunaCredito = CAMPOS_CREDITO_MES[campo];
    const creditado = Number(mes[colunaCredito]);
    const alvo = depositado ? Math.max(0, Math.round((Number.isFinite(valor) ? valor : 0) * 100) / 100) : 0;
    const conta = await contaDoDeposito(tx, campo);
    let creditoFinal = 0;
    if (conta) {
      const delta = Math.round((alvo - creditado) * 100) / 100;
      if (Math.abs(delta) >= 0.005) {
        const saldo = Math.max(0, Math.round((Number(conta.saldo) + delta) * 100) / 100);
        await tx.contaBancaria.update({ where: { id: conta.id }, data: { saldo } });
        await registrarTransacao(tx, {
          contaId: conta.id,
          tipo: depositado ? "DEPOSITO" : "ESTORNO",
          descricao: depositado ? `Depósito: ${ROTULO_DEPOSITO[campo]}` : `Depósito desmarcado: ${ROTULO_DEPOSITO[campo]}`,
          valor: delta,
          competencia,
        });
      }
      creditoFinal = alvo;
    }
    return tx.mesFinanceiro.update({
      where: { id: mes.id },
      data: { ...flag, [colunaCredito]: creditoFinal },
    });
  });
};

export const confirmarSobraAnterior = async (competencia: string, valor: number): Promise<MesComItens> => {
  const mes = await buscarMes(competencia);
  if (!mes) throw new Error("Mês não encontrado.");
  garantirMesAberto(mes);
  const valorOk = Number.isFinite(valor) ? Math.max(0, Math.round(valor * 100) / 100) : 0;
  const nome = `${PREFIXO_SOBRA}${formatarNomeMes(avancarCompetencia(competencia, -1))}`;

  return prisma.$transaction(async (tx) => {
    await tx.itemFinanceiro.deleteMany({
      where: { mesId: mes.id, tipo: "SALDO", nome: { startsWith: PREFIXO_SOBRA } },
    });
    if (valorOk > 0) {
      const ultimo = await tx.itemFinanceiro.aggregate({ where: { mesId: mes.id }, _max: { ordem: true } });
      await tx.itemFinanceiro.create({
        data: { mesId: mes.id, tipo: "SALDO", nome, valor: valorOk, ordem: (ultimo._max.ordem ?? -1) + 1 },
      });
    }
    return tx.mesFinanceiro.update({
      where: { id: mes.id },
      data: { sobraAnteriorConfirmada: true },
      include: incluirItens,
    });
  });
};

/** Conta fixa entra/sai nos meses seguintes abertos — não mexe no passado. */
const cascatearContasFixasParaFrente = async (
  tx: Prisma.TransactionClient,
  competencia: string,
  adicionadas: ContaFixaResumo[],
  removidas: ContaFixaResumo[],
) => {
  if (adicionadas.length === 0 && removidas.length === 0) return;

  const futuros = await tx.mesFinanceiro.findMany({
    where: { competencia: { gt: competencia }, fechado: false },
    include: { itens: { where: { tipo: "CONTA" }, orderBy: { ordem: "asc" } } },
    orderBy: { competencia: "asc" },
  });

  for (const futuro of futuros) {
    const chavesAtuais = new Set(futuro.itens.map((item) => nomeChave(item.nome)));

    for (const rem of removidas) {
      const chave = nomeChave(rem.nome);
      const ids = futuro.itens.filter((item) => nomeChave(item.nome) === chave).map((item) => item.id);
      if (ids.length === 0) continue;
      await tx.itemFinanceiro.deleteMany({ where: { id: { in: ids } } });
      chavesAtuais.delete(chave);
    }

    for (const add of adicionadas) {
      const chave = nomeChave(add.nome);
      if (chavesAtuais.has(chave)) continue;
      const ultimo = await tx.itemFinanceiro.aggregate({
        where: { mesId: futuro.id },
        _max: { ordem: true },
      });
      await tx.itemFinanceiro.create({
        data: {
          mesId: futuro.id,
          tipo: "CONTA",
          nome: add.nome,
          valor: add.valor,
          pago: false,
          ordem: (ultimo._max.ordem ?? -1) + 1,
        },
      });
      chavesAtuais.add(chave);
    }
  }
};

/**
 * Salário (com valor) e vales (estrutura com valor 0) entram/saem nos meses
 * seguintes abertos. Bico/venda não cascateiam.
 */
const cascatearGanhosParaFrente = async (
  tx: Prisma.TransactionClient,
  competencia: string,
  adicionadas: GanhoRecorrenteResumo[],
  removidas: GanhoRecorrenteResumo[],
) => {
  if (adicionadas.length === 0 && removidas.length === 0) return;

  const futuros = await tx.mesFinanceiro.findMany({
    where: { competencia: { gt: competencia }, fechado: false },
    include: {
      itens: {
        where: { tipo: { in: ["SALDO", "EXTRA"] } },
        orderBy: { ordem: "asc" },
      },
    },
    orderBy: { competencia: "asc" },
  });

  for (const futuro of futuros) {
    const chavesAtuais = new Set(
      futuro.itens.map((item) =>
        chaveGanhoRecorrente({
          tipo: item.tipo,
          papel: item.papel,
          nome: item.nome,
        }),
      ),
    );

    for (const rem of removidas) {
      const chave = chaveGanhoRecorrente(rem);
      const ids = futuro.itens
        .filter(
          (item) =>
            chaveGanhoRecorrente({ tipo: item.tipo, papel: item.papel, nome: item.nome }) === chave,
        )
        .map((item) => item.id);
      if (ids.length === 0) continue;
      await tx.itemFinanceiro.deleteMany({ where: { id: { in: ids } } });
      chavesAtuais.delete(chave);
    }

    for (const add of adicionadas) {
      const chave = chaveGanhoRecorrente(add);
      if (chavesAtuais.has(chave)) continue;
      const ultimo = await tx.itemFinanceiro.aggregate({
        where: { mesId: futuro.id },
        _max: { ordem: true },
      });
      await tx.itemFinanceiro.create({
        data: {
          mesId: futuro.id,
          tipo: add.tipo,
          nome: add.nome,
          valor: add.regra === "vale" ? 0 : add.valor,
          papel: add.papel,
          pago: false,
          ordem: (ultimo._max.ordem ?? -1) + 1,
          fonteRendaId: add.fonteRendaId,
        },
      });
      chavesAtuais.add(chave);
    }
  }
};

export const salvarMes = async (payload: MesDTO): Promise<MesComItens> => {
  if (!isCompetencia(payload.competencia)) {
    throw new Error("Competência inválida. Use o formato AAAA-MM.");
  }

  return prisma.$transaction(async (tx) => {
    const existente = await tx.mesFinanceiro.findUnique({
      where: { competencia: payload.competencia },
      include: {
        itens: {
          where: { tipo: { in: ["CONTA", "SALDO", "EXTRA"] } },
          include: { fonteRenda: { select: { tipo: true } } },
        },
      },
    });
    if (existente) garantirMesAberto(existente);

    const contasAntes: ContaFixaResumo[] = (existente?.itens ?? [])
      .filter((item) => item.tipo === "CONTA")
      .map((item) => ({
        nome: item.nome,
        valor: Number(item.valor),
      }));
    const contasDepois: ContaFixaResumo[] = payload.itens
      .filter((item) => item.tipo === "CONTA")
      .map((item) => ({
        nome: item.nome.trim() || "Sem nome",
        valor: Number(item.valor) || 0,
      }));
    const { adicionadas, removidas } = diffContasFixas(contasAntes, contasDepois);

    const tipoPorFonteAntes = mapaTipoPorFonteDeItens(existente?.itens ?? []);
    const idsFontePayload = [
      ...new Set(
        payload.itens
          .map((item) => item.fonteRendaId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const fontesPayload =
      idsFontePayload.length > 0
        ? await tx.fonteRenda.findMany({
            where: { id: { in: idsFontePayload } },
            select: { id: true, tipo: true },
          })
        : [];
    const tipoPorFonteDepois: Record<string, TipoRenda> = {
      ...tipoPorFonteAntes,
      ...Object.fromEntries(fontesPayload.map((fonte) => [fonte.id, fonte.tipo])),
    };

    const ganhosAntes = ganhosRecorrentesDe(
      (existente?.itens ?? []).map((item) => ({
        tipo: item.tipo,
        nome: item.nome,
        valor: Number(item.valor),
        papel: item.papel,
        fonteRendaId: item.fonteRendaId,
      })),
      tipoPorFonteAntes,
    );
    const ganhosDepois = ganhosRecorrentesDe(
      payload.itens.map((item) => ({
        tipo: item.tipo,
        nome: item.nome.trim() || "Sem nome",
        valor: Number(item.valor) || 0,
        papel: item.papel ?? null,
        fonteRendaId: item.fonteRendaId ?? null,
      })),
      tipoPorFonteDepois,
    );
    const { adicionadas: ganhosAdd, removidas: ganhosRem } = diffGanhosRecorrentes(
      ganhosAntes,
      ganhosDepois,
    );

    const mes = await tx.mesFinanceiro.upsert({
      where: { competencia: payload.competencia },
      create: {
        competencia: payload.competencia,
        feiraReal: payload.feiraReal,
        cartaoReal: payload.cartaoReal,
        gasolinaReal: payload.gasolinaReal,
        fundoReal: payload.fundoReal,
        alttabReal: payload.alttabReal,
        poupancaReal: payload.poupancaReal,
        reservaReal: payload.reservaReal,
        metaReal: payload.metaReal,
        poupancaEditado: payload.poupancaEditado,
        fundoEditado: payload.fundoEditado,
        alttabEditado: payload.alttabEditado,
        reservaEditado: payload.reservaEditado,
        metaEditado: payload.metaEditado,
      },
      update: {
        feiraReal: payload.feiraReal,
        cartaoReal: payload.cartaoReal,
        gasolinaReal: payload.gasolinaReal,
        fundoReal: payload.fundoReal,
        alttabReal: payload.alttabReal,
        poupancaReal: payload.poupancaReal,
        reservaReal: payload.reservaReal,
        metaReal: payload.metaReal,
        poupancaEditado: payload.poupancaEditado,
        fundoEditado:
          payload.fundoEditado || (existente ? Math.abs(Number(existente.fundoReal) - payload.fundoReal) > 0.004 : false),
        alttabEditado:
          payload.alttabEditado || (existente ? Math.abs(Number(existente.alttabReal) - payload.alttabReal) > 0.004 : false),
        reservaEditado:
          payload.reservaEditado ||
          (existente ? Math.abs(Number(existente.reservaReal) - payload.reservaReal) > 0.004 : false),
        metaEditado:
          payload.metaEditado || (existente ? Math.abs(Number(existente.metaReal) - payload.metaReal) > 0.004 : false),
      },
    });

    await tx.itemFinanceiro.deleteMany({ where: { mesId: mes.id } });
    if (payload.itens.length) {
      await tx.itemFinanceiro.createMany({
        data: payload.itens.map((item, ordem) => ({
          mesId: mes.id,
          tipo: item.tipo,
          nome: item.nome.trim() || "Sem nome",
          valor: item.valor,
          papel: item.tipo === "EXTRA" ? (item.papel ?? "OUTRO") : null,
          ordem: item.ordem ?? ordem,
          pago: item.tipo === "CONTA" || item.tipo === "EXTRA_MES" || item.tipo === "ANUAL" ? Boolean(item.pago) : false,
          meioPagamento:
            (item.tipo === "CONTA" || item.tipo === "EXTRA_MES" || item.tipo === "ANUAL") && item.pago
              ? (item.meioPagamento ?? null)
              : null,
          fonteRendaId: item.fonteRendaId ?? null,
          contaAnualId: item.contaAnualId ?? null,
        })),
      });
    }

    await cascatearContasFixasParaFrente(tx, payload.competencia, adicionadas, removidas);
    await cascatearGanhosParaFrente(tx, payload.competencia, ganhosAdd, ganhosRem);

    return tx.mesFinanceiro.findUniqueOrThrow({
      where: { id: mes.id },
      include: incluirItens,
    });
  }).then(async (salvo) => (await sincronizarContasAnuaisDoMes(salvo.id)) ?? salvo);
};

export const listarMesesRecentes = async (limite = 6): Promise<MesComItens[]> => {
  const meses = await prisma.mesFinanceiro.findMany({
    include: incluirItens,
    orderBy: { competencia: "desc" },
    take: limite,
  });
  return meses.reverse();
};

export const listarResumos = async () => {
  const meses = await prisma.mesFinanceiro.findMany({
    include: incluirItens,
    orderBy: { competencia: "asc" },
  });
  const [compras, recorrentes, preferencia, emprestimos] = await Promise.all([
    listarComprasCartao(),
    listarRecorrentesCartao(),
    obterPreferenciaCasa(),
    listarEmprestimosMeta(),
  ]);
  const cartaoFixo = somarRecorrentes(recorrentes);

  return meses.map((mes) => {
    const resultado = calcularMesPersistido(
      mes,
      faturaDoMes(compras, mes.competencia),
      preferencia.gastoPessoalMes,
      somarDevolucao(emprestimos, mes.competencia),
      cartaoFixo,
    );
    const dto = mesParaDto(mes);
    const progresso = progressoPagamento(dto.itens);
    return {
      competencia: mes.competencia,
      ganhou: resultado.resumo.ganhou,
      gastoMensal: resultado.gastoMensal,
      gasto: resultado.resumo.gasto,
      investido: resultado.investimentos.totalInvestido,
      sobrou: resultado.resumo.sobrou,
      meta: resultado.distribuicao.metaFinal,
      contasPagas: progresso.pagas,
      contasTotal: progresso.total,
      fechado: mes.fechado,
    };
  });
};

export const criarProximoMes = async (atual: string, copiarValoresDe?: unknown) => {
  const proximo = avancarCompetencia(atual);
  const existente = await buscarMes(proximo);
  if (existente) return { mes: mesParaDto(existente), criado: false };

  const origem = await buscarMes(atual);
  const tipos = tiposCopiaValidos(copiarValoresDe);
  const criado = origem
    ? await prisma.mesFinanceiro.create({
        data: clonarMes(origem, proximo, tipos),
        include: incluirItens,
      })
    : await obterOuCriarMes(proximo);
  const mes =
    (await sincronizarFolhaDoMes(criado.id, { incluirNovasRendas: !origem })) ?? criado;

  return { mes: mesParaDto(mes), criado: true };
};

export const trazerValoresMesAnterior = async (competencia: string, copiarValoresDe: unknown) => {
  const mes = await buscarMes(competencia);
  if (!mes) throw new Error("Mês não encontrado.");
  garantirMesAberto(mes);

  const anterior = await buscarMes(avancarCompetencia(competencia, -1));
  if (!anterior) throw new Error("Não há mês anterior para copiar.");

  const tipos = tiposCopiaValidos(copiarValoresDe);
  const destino = mesParaDto(mes);
  const origem = mesParaDto(anterior);
  const tipoPorFonteId = {
    ...mapaTipoPorFonteDeItens(mes.itens),
    ...mapaTipoPorFonteDeItens(anterior.itens),
  };
  return salvarMes({
    ...destino,
    itens: aplicarValoresDoMesAnterior(destino.itens, origem.itens, tipos, tipoPorFonteId).map(
      (item) => ({
        ...item,
        pago: Boolean(item.pago),
      }),
    ),
  });
};

export const definirMesFechado = async (competencia: string, fechado: boolean) => {
  if (!isCompetencia(competencia)) {
    throw new Error("Competência inválida. Use o formato AAAA-MM.");
  }

  const mes = await prisma.mesFinanceiro.findUnique({ where: { competencia } });
  if (!mes) throw new Error("Mês não encontrado.");
  if (mes.fechado === fechado) {
    return prisma.mesFinanceiro.findUniqueOrThrow({
      where: { competencia },
      include: incluirItens,
    });
  }

  return prisma.mesFinanceiro.update({
    where: { competencia },
    data: {
      fechado,
      fechadoEm: fechado ? new Date() : null,
    },
    include: incluirItens,
  });
};
