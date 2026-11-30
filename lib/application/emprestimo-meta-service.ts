import { prisma } from "@/lib/db/prisma";
import { registrarTransacao } from "@/lib/application/transacao-service";
import {
  emprestimoComSituacao,
  emprestimoParaDto,
  type DesfazerReposicaoPayload,
  type DevolucaoMetaPayload,
  type EmprestimoMetaComSituacao,
  type EmprestimoMetaPayload,
} from "@/lib/application/emprestimo-meta-mapper";
import { valorDaParcela } from "@/lib/domain/financeiro/cartao";
import { competenciaAtual, isCompetencia } from "@/lib/domain/financeiro/competencia";
import { contaPodeSacar } from "@/lib/domain/financeiro/conta";
import {
  abertoEmprestimoMeta,
  avaliarReposicao,
  devolverParaMeta,
  sacarDaMeta,
  somarDevolucao,
} from "@/lib/domain/financeiro/emprestimo-meta";
import {
  descricaoReposicao,
  emprestimoIdDaDescricaoReposicao,
  montarLinhasReposicaoInicio,
  type LinhaReposicaoInicio,
} from "@/lib/domain/financeiro/reposicao-inicio";

const LIMITE_NOME = 80;

const incluirConta = { conta: { select: { nome: true, finalidade: true } } } as const;

const validarPayload = (payload: EmprestimoMetaPayload) => {
  const nome = payload.nome.trim();
  if (!nome) throw new Error("Informe o motivo da retirada.");
  if (nome.length > LIMITE_NOME) throw new Error("O nome da retirada é longo demais.");
  const valorTotal = Number(payload.valorTotal);
  if (!Number.isFinite(valorTotal) || valorTotal <= 0) {
    throw new Error("Informe o valor da retirada.");
  }
  const parcelas = Math.trunc(Number(payload.parcelas));
  if (!Number.isFinite(parcelas) || parcelas < 1 || parcelas > 48) {
    throw new Error("Informe de 1 a 48 parcelas para repor.");
  }
  if (!isCompetencia(payload.competenciaInicio)) {
    throw new Error("Informe o mês da primeira reposição.");
  }
  return {
    nome,
    valorTotal,
    parcelas,
    valorParcela: valorDaParcela(valorTotal, parcelas, 0),
    competenciaInicio: payload.competenciaInicio,
  };
};

const contaSacavel = async (contaId?: string) => {
  if (contaId) {
    const conta = await prisma.contaBancaria.findUnique({ where: { id: contaId } });
    if (!conta) throw new Error("Conta não encontrada.");
    if (!contaPodeSacar(conta.finalidade)) {
      throw new Error("Só poupança, reserva e meta podem ter retirada.");
    }
    return conta;
  }
  const conta = await prisma.contaBancaria.findFirst({
    where: { finalidade: { in: ["META", "RESERVA", "POUPANCA"] } },
    orderBy: [{ ordem: "asc" }, { criadoEm: "asc" }],
  });
  if (!conta) throw new Error("Cadastre poupança, reserva ou meta antes de sacar.");
  return conta;
};

export const listarEmprestimosMeta = async (
  competencia = competenciaAtual(),
): Promise<EmprestimoMetaComSituacao[]> => {
  const emprestimos = await prisma.emprestimoMeta.findMany({
    include: incluirConta,
    orderBy: [{ competenciaInicio: "desc" }, { criadoEm: "desc" }],
  });
  return emprestimos.map((emprestimo) => emprestimoComSituacao(emprestimoParaDto(emprestimo), competencia));
};

export const reposicaoMetaNaCompetencia = async (competencia: string) => {
  const emprestimos = await listarEmprestimosMeta(competencia);
  return somarDevolucao(emprestimos, competencia);
};

export const registrarSaqueMeta = async (payload: EmprestimoMetaPayload): Promise<EmprestimoMetaComSituacao> => {
  const dados = validarPayload(payload);
  const conta = await contaSacavel(payload.contaId);
  const sobraMes = Number.isFinite(Number(payload.sobraMes)) ? Number(payload.sobraMes) : 0;
  const plano = avaliarReposicao(dados.valorTotal, dados.parcelas, sobraMes);
  if (!plano.cabeNoMes && !payload.confirmado) {
    throw new Error(
      "Não dá para repor essa retirada sem deixar o mês negativo. Confirme se quiser seguir mesmo assim.",
    );
  }
  const saque = sacarDaMeta(Number(conta.saldo), dados.valorTotal);
  const ultima = await prisma.emprestimoMeta.findFirst({
    orderBy: { ordem: "desc" },
    select: { ordem: true },
  });

  const criado = await prisma.$transaction(async (tx) => {
    await tx.contaBancaria.update({
      where: { id: conta.id },
      data: { saldo: saque.saldo },
    });
    await registrarTransacao(tx, {
      contaId: conta.id,
      tipo: "RETIRADA",
      descricao: dados.nome,
      valor: -dados.valorTotal,
    });
    return tx.emprestimoMeta.create({
      data: {
        ...dados,
        pagoTotal: 0,
        contaId: conta.id,
        ordem: (ultima?.ordem ?? -1) + 1,
      },
      include: incluirConta,
    });
  });

  return emprestimoComSituacao(emprestimoParaDto(criado));
};

const competenciaDaReposicao = (competencia?: string) => {
  if (competencia) {
    if (!isCompetencia(competencia)) throw new Error("Competência inválida.");
    return competencia;
  }
  return competenciaAtual();
};

/** Soma das REPOSIÇÕES da competência, indexadas pelo id do empréstimo. */
export const somarReposicoesNoMes = async (competencia: string): Promise<Record<string, number>> => {
  if (!isCompetencia(competencia)) return {};
  const linhas = await prisma.transacao.findMany({
    where: { tipo: "REPOSICAO", competencia },
    select: { descricao: true, valor: true },
  });
  const mapa: Record<string, number> = {};
  for (const linha of linhas) {
    const id = emprestimoIdDaDescricaoReposicao(linha.descricao);
    if (!id) continue;
    mapa[id] = Math.round(((mapa[id] ?? 0) + Number(linha.valor)) * 100) / 100;
  }
  return mapa;
};

export const listarLinhasReposicaoInicio = async (
  competencia: string,
): Promise<LinhaReposicaoInicio[]> => {
  const [emprestimos, reporNoMes] = await Promise.all([
    listarEmprestimosMeta(competencia),
    somarReposicoesNoMes(competencia),
  ]);
  return montarLinhasReposicaoInicio(emprestimos, competencia, reporNoMes);
};

export const devolverEmprestimoMeta = async (
  payload: DevolucaoMetaPayload,
): Promise<EmprestimoMetaComSituacao> => {
  const competencia = competenciaDaReposicao(payload.competencia);
  const existente = await prisma.emprestimoMeta.findUnique({
    where: { id: payload.id },
    include: { conta: true },
  });
  if (!existente) throw new Error("Retirada não encontrada.");
  const aberto = abertoEmprestimoMeta({
    valorTotal: Number(existente.valorTotal),
    pagoTotal: Number(existente.pagoTotal),
  });
  const devolucao = devolverParaMeta(Number(existente.conta.saldo), aberto, payload.valor);

  const atualizado = await prisma.$transaction(async (tx) => {
    await tx.contaBancaria.update({
      where: { id: existente.contaId },
      data: { saldo: devolucao.saldo },
    });
    await registrarTransacao(tx, {
      contaId: existente.contaId,
      tipo: "REPOSICAO",
      descricao: descricaoReposicao(existente.nome, existente.id),
      valor: devolucao.pago,
      competencia,
    });
    return tx.emprestimoMeta.update({
      where: { id: existente.id },
      data: { pagoTotal: Number(existente.pagoTotal) + devolucao.pago },
      include: incluirConta,
    });
  });

  return emprestimoComSituacao(emprestimoParaDto(atualizado), competencia);
};

export const desfazerReposicaoCompetencia = async (
  payload: DesfazerReposicaoPayload,
): Promise<EmprestimoMetaComSituacao> => {
  const competencia = competenciaDaReposicao(payload.competencia);
  const existente = await prisma.emprestimoMeta.findUnique({
    where: { id: payload.id },
    include: { conta: true },
  });
  if (!existente) throw new Error("Retirada não encontrada.");

  const marcador = `[#${existente.id}]`;
  const reposicoes = await prisma.transacao.findMany({
    where: {
      tipo: "REPOSICAO",
      competencia,
      contaId: existente.contaId,
      descricao: { contains: marcador },
    },
  });
  const total = Math.round(reposicoes.reduce((acc, linha) => acc + Number(linha.valor), 0) * 100) / 100;
  if (total < 0.005) throw new Error("Não há reposição deste mês para desfazer.");

  const pagoAtual = Number(existente.pagoTotal);
  const estorno = Math.min(total, pagoAtual);
  const saldoAtual = Number(existente.conta.saldo);
  if (estorno > saldoAtual + 0.005) {
    throw new Error("A caixinha não tem saldo para desfazer essa reposição.");
  }

  const atualizado = await prisma.$transaction(async (tx) => {
    await tx.contaBancaria.update({
      where: { id: existente.contaId },
      data: { saldo: Math.round((saldoAtual - estorno) * 100) / 100 },
    });
    await tx.transacao.deleteMany({
      where: { id: { in: reposicoes.map((linha) => linha.id) } },
    });
    await registrarTransacao(tx, {
      contaId: existente.contaId,
      tipo: "ESTORNO",
      descricao: `Desfeita reposição: ${existente.nome}`,
      valor: -estorno,
      competencia,
    });
    return tx.emprestimoMeta.update({
      where: { id: existente.id },
      data: { pagoTotal: Math.round((pagoAtual - estorno) * 100) / 100 },
      include: incluirConta,
    });
  });

  return emprestimoComSituacao(emprestimoParaDto(atualizado), competencia);
};

export const excluirEmprestimoMeta = async (id: string) => {
  const existente = await prisma.emprestimoMeta.findUnique({
    where: { id },
    include: { conta: true },
  });
  if (!existente) throw new Error("Retirada não encontrada.");
  const pago = Number(existente.pagoTotal);
  const valorTotal = Number(existente.valorTotal);

  if (pago < 0.005) {
    await prisma.$transaction(async (tx) => {
      await tx.contaBancaria.update({
        where: { id: existente.contaId },
        data: { saldo: Number(existente.conta.saldo) + valorTotal },
      });
      await registrarTransacao(tx, {
        contaId: existente.contaId,
        tipo: "ESTORNO",
        descricao: `Desfeito: ${existente.nome}`,
        valor: valorTotal,
      });
      await tx.emprestimoMeta.delete({ where: { id } });
    });
    return;
  }

  await prisma.emprestimoMeta.delete({ where: { id } });
};
