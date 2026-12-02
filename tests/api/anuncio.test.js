process.env.NODE_ENV = 'test';

process.env.ROTAS_PUBLICAS = [
  'POST:/auth/register',
  'POST:/auth/login',
  'POST:/auth/logout',
  'POST:/auth/recuperar-senha',
  'POST:/auth/redefinir-senha',
  'GET:/health',
  'GET:/anuncios',
  'GET:/anuncios/destaques',
  'GET:/anuncios/*',
].join(',');
('');

const request = require('supertest');
const bcrypt = require('bcrypt');
const { Op } = require('sequelize');

jest.mock('../../src/config/cloudinary', () => {
  let contadorUploads = 0;

  return {
    uploadImagem: jest.fn().mockImplementation(async () => {
      contadorUploads += 1;

      const identificador =
        contadorUploads === 1 ? 'anuncio-teste' : `anuncio-teste-${contadorUploads}`;

      return {
        url: `https://teste.easymeat.com/${identificador}.jpg`,
        publicId: `easymeat-test/${identificador}`,
      };
    }),

    removerImagem: jest.fn().mockResolvedValue(true),

    cloudinary: {
      uploader: {
        upload: jest.fn(),
        destroy: jest.fn(),
      },
    },

    cloudinaryHabilitado: false,
  };
});

const { uploadImagem, removerImagem } = require('../../src/config/cloudinary');

const app = require('../../src/app');
const env = require('../../src/config/env');

const { sequelize, usuario, anuncio, anuncioImagem } = require('../../src/models');

const emailsCriados = [];
const anunciosCriados = [];

let bancoConectado = false;

const senhaTeste = 'Senha@123';

function gerarEmailTeste() {
  const identificador = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const email = `anuncio-${identificador}@easymeat.test`;

  emailsCriados.push(email);

  return email;
}

async function criarUsuario(tipoUsuario = 'VENDEDOR') {
  return usuario.create({
    nome: `Usuário ${tipoUsuario} Teste`,
    email: gerarEmailTeste(),
    senha: bcrypt.hashSync(senhaTeste, env.bcrypt_salt),
    telefone: '11999999999',
    cidade: 'São Paulo',
    estado: 'SP',
    tipoUsuario,
    status: 'ATIVO',
  });
}

function extrairCookie(resposta) {
  const cookies = resposta.headers['set-cookie'];

  if (!cookies) {
    throw new Error('Cookie de autenticação não encontrado.');
  }

  const cookie = cookies.find((item) => item.startsWith(`${env.jwt_cookie_nome}=`));

  if (!cookie) {
    throw new Error('Cookie JWT não encontrado.');
  }

  return cookie.split(';')[0];
}

async function autenticarUsuario(email) {
  const resposta = await request(app).post('/auth/login').send({
    email,
    senha: senhaTeste,
  });

  expect(resposta.status).toBe(200);

  return extrairCookie(resposta);
}

function dadosNovoAnuncio(dadosAdicionais = {}) {
  return {
    titulo: 'Picanha para venda',
    descricao: 'Produto de qualidade para comércio.',
    categoria: 'BOVINA',
    tipoCarne: 'Picanha',
    quantidade: 100,
    preco: 35.9,
    cidade: 'São Paulo',
    estado: 'SP',
    ...dadosAdicionais,
  };
}

async function criarAnuncio(usuarioId, dadosAdicionais = {}) {
  const dados = {
    usuarioId,
    titulo: 'Anúncio de teste',
    descricao: 'Descrição do anúncio utilizado nos testes.',
    categoria: 'BOVINA',
    tipoCarne: 'Picanha',
    quantidade: 100,
    preco: 35.9,
    cidade: 'São Paulo',
    estado: 'SP',
    status: 'ATIVO',
    destaque: false,
    visualizacoes: 0,
    ...dadosAdicionais,
  };

  const novoAnuncio = await anuncio.create(dados);

  anunciosCriados.push(novoAnuncio.id);

  return novoAnuncio;
}

beforeAll(async () => {
  if (env.node_env !== 'test') {
    throw new Error('Os testes devem executar com NODE_ENV=test.');
  }

  if (sequelize.config.database === env.banco.database) {
    throw new Error('O banco de testes não pode ser o mesmo banco de desenvolvimento.');
  }

  await sequelize.authenticate();
  bancoConectado = true;

  await sequelize.sync();
});

afterAll(async () => {
  try {
    if (bancoConectado) {
      if (anunciosCriados.length > 0) {
        await anuncioImagem.destroy({
          where: {
            anuncioId: {
              [Op.in]: anunciosCriados,
            },
          },
        });

        await anuncio.destroy({
          where: {
            id: {
              [Op.in]: anunciosCriados,
            },
          },
        });
      }

      if (emailsCriados.length > 0) {
        await usuario.destroy({
          where: {
            email: {
              [Op.in]: emailsCriados,
            },
          },
        });
      }
    }
  } finally {
    if (bancoConectado) {
      await sequelize.close();
    }
  }
});

describe('API - Listagem e filtros de anúncios', () => {
  let vendedor;

  beforeAll(async () => {
    vendedor = await criarUsuario('VENDEDOR');
  });

  test('ANUNCIO-001: deve listar anúncios ativos', async () => {
    const primeiro = await criarAnuncio(vendedor.id);
    const segundo = await criarAnuncio(vendedor.id, {
      titulo: 'Anúncio de carne suína',
      categoria: 'SUINA',
      tipoCarne: 'Pernil',
    });

    const resposta = await request(app).get('/anuncios');

    expect(resposta.status).toBe(200);

    expect(resposta.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: primeiro.id,
        }),
        expect.objectContaining({
          id: segundo.id,
        }),
      ])
    );

    expect(resposta.body.total).toBeGreaterThanOrEqual(2);
  });

  test('ANUNCIO-002: deve respeitar a paginação', async () => {
    await criarAnuncio(vendedor.id, {
      titulo: 'Anúncio paginação 1',
    });

    await criarAnuncio(vendedor.id, {
      titulo: 'Anúncio paginação 2',
    });

    const resposta = await request(app).get('/anuncios').query({
      pagina: 1,
      limite: 1,
    });

    expect(resposta.status).toBe(200);
    expect(resposta.body.items).toHaveLength(1);
    expect(resposta.body.pagina).toBe(1);
    expect(resposta.body.limite).toBe(1);
    expect(resposta.body.totalPaginas).toBeGreaterThanOrEqual(1);
  });

  test('ANUNCIO-003: deve filtrar anúncios por categoria', async () => {
    const anuncioBovino = await criarAnuncio(vendedor.id, {
      categoria: 'BOVINA',
      titulo: 'Carne bovina filtrada',
    });

    await criarAnuncio(vendedor.id, {
      categoria: 'SUINA',
      titulo: 'Carne suína não filtrada',
    });

    const resposta = await request(app).get('/anuncios').query({
      categoria: 'BOVINA',
    });

    expect(resposta.status).toBe(200);

    expect(resposta.body.items.length).toBeGreaterThan(0);

    expect(resposta.body.items.every((item) => item.categoria === 'BOVINA')).toBe(true);

    expect(resposta.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: anuncioBovino.id,
        }),
      ])
    );
  });

  test('ANUNCIO-004: deve filtrar anúncios por cidade', async () => {
    const anuncioSaoPaulo = await criarAnuncio(vendedor.id, {
      cidade: 'São Paulo',
    });

    await criarAnuncio(vendedor.id, {
      cidade: 'Campinas',
    });

    const resposta = await request(app).get('/anuncios').query({
      cidade: 'São Paulo',
    });

    expect(resposta.status).toBe(200);

    expect(resposta.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: anuncioSaoPaulo.id,
        }),
      ])
    );

    expect(
      resposta.body.items.every((item) => item.cidade.toLowerCase().includes('são paulo'))
    ).toBe(true);
  });

  test('ANUNCIO-005: deve ordenar anúncios pelo menor preço', async () => {
    await criarAnuncio(vendedor.id, {
      preco: 50,
    });

    await criarAnuncio(vendedor.id, {
      preco: 20,
    });

    await criarAnuncio(vendedor.id, {
      preco: 35,
    });

    const resposta = await request(app).get('/anuncios').query({
      ordenacao: 'menor-preco',
    });

    expect(resposta.status).toBe(200);

    const precos = resposta.body.items.map((item) => Number(item.preco));

    expect(precos).toEqual([...precos].sort((a, b) => a - b));
  });

  test('ANUNCIO-006: não deve listar anúncios excluídos', async () => {
    const anuncioAtivo = await criarAnuncio(vendedor.id);

    const anuncioExcluido = await criarAnuncio(vendedor.id, {
      status: 'EXCLUIDO',
    });

    const resposta = await request(app).get('/anuncios');

    expect(resposta.status).toBe(200);

    const idsRetornados = resposta.body.items.map((item) => item.id);

    expect(idsRetornados).toContain(anuncioAtivo.id);
    expect(idsRetornados).not.toContain(anuncioExcluido.id);
  });

  test('ANUNCIO-007: deve consultar um anúncio existente por ID', async () => {
    const novoAnuncio = await criarAnuncio(vendedor.id, {
      titulo: 'Picanha para consulta individual',
    });

    const resposta = await request(app).get(`/anuncios/${novoAnuncio.id}`);

    expect(resposta.status).toBe(200);
    expect(resposta.body.id).toBe(novoAnuncio.id);
    expect(resposta.body.titulo).toBe('Picanha para consulta individual');
    expect(resposta.body.categoria).toBe('BOVINA');
    expect(resposta.body.visualizacoes).toBe(1);
  });

  test('ANUNCIO-008: deve retornar 404 ao consultar anúncio inexistente', async () => {
    const { randomUUID } = require('crypto');
    const idInexistente = randomUUID();

    const resposta = await request(app).get(`/anuncios/${idInexistente}`);

    expect(resposta.status).toBe(404);
    expect(resposta.body.message).toBe('Anúncio não encontrado.');
  });

  test('ANUNCIO-009: não deve permitir consultar anúncio excluído', async () => {
    const anuncioExcluido = await criarAnuncio(vendedor.id, {
      status: 'EXCLUIDO',
    });

    const resposta = await request(app).get(`/anuncios/${anuncioExcluido.id}`);

    expect(resposta.status).toBe(404);
    expect(resposta.body.message).toBe('Anúncio não encontrado.');
  });

  test('ANUNCIO-010: deve incrementar visualizações na primeira consulta', async () => {
    const novoAnuncio = await criarAnuncio(vendedor.id);

    expect(novoAnuncio.visualizacoes).toBe(0);

    const resposta = await request(app).get(`/anuncios/${novoAnuncio.id}`);

    expect(resposta.status).toBe(200);
    expect(resposta.body.visualizacoes).toBe(1);

    const anuncioAtualizado = await anuncio.findByPk(novoAnuncio.id);

    expect(anuncioAtualizado.visualizacoes).toBe(1);
  });

  test('ANUNCIO-011: deve incrementar visualizações a cada nova consulta', async () => {
    const novoAnuncio = await criarAnuncio(vendedor.id);

    const primeiraConsulta = await request(app).get(`/anuncios/${novoAnuncio.id}`);

    const segundaConsulta = await request(app).get(`/anuncios/${novoAnuncio.id}`);

    expect(primeiraConsulta.status).toBe(200);
    expect(segundaConsulta.status).toBe(200);

    expect(primeiraConsulta.body.visualizacoes).toBe(1);
    expect(segundaConsulta.body.visualizacoes).toBe(2);

    const anuncioAtualizado = await anuncio.findByPk(novoAnuncio.id);

    expect(anuncioAtualizado.visualizacoes).toBe(2);
  });

  test('ANUNCIO-012: vendedor deve cadastrar anúncio com dados válidos', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .send(dadosNovoAnuncio());

    expect(resposta.status).toBe(201);
    expect(resposta.body.titulo).toBe('Picanha para venda');
    expect(resposta.body.categoria).toBe('BOVINA');
    expect(resposta.body.preco).toBe(35.9);

    anunciosCriados.push(resposta.body.id);

    const anuncioSalvo = await anuncio.findByPk(resposta.body.id);

    expect(anuncioSalvo).not.toBeNull();
    expect(anuncioSalvo.usuarioId).toBe(vendedor.id);
  });

  test('ANUNCIO-013: administrador deve cadastrar anúncio', async () => {
    const admin = await criarUsuario('ADMIN');
    const cookie = await autenticarUsuario(admin.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .send(
        dadosNovoAnuncio({
          titulo: 'Carne bovina anunciada pelo administrador',
        })
      );

    expect(resposta.status).toBe(201);
    expect(resposta.body.titulo).toBe('Carne bovina anunciada pelo administrador');

    anunciosCriados.push(resposta.body.id);
  });

  test('ANUNCIO-014: comprador não deve cadastrar anúncio', async () => {
    const comprador = await criarUsuario('COMPRADOR');
    const cookie = await autenticarUsuario(comprador.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .send(dadosNovoAnuncio());

    expect(resposta.status).toBe(403);
    expect(resposta.body.message).toBe(
      'Acesso permitido apenas para vendedores ou administradores.'
    );

    const anuncioSalvo = await anuncio.findOne({
      where: {
        usuarioId: comprador.id,
      },
    });

    expect(anuncioSalvo).toBeNull();
  });

  test('ANUNCIO-015: deve impedir cadastro sem autenticação', async () => {
    const resposta = await request(app).post('/anuncios').send(dadosNovoAnuncio());

    expect(resposta.status).toBe(401);
    expect(resposta.body.message).toBe('Token não informado.');
  });

  test('ANUNCIO-016: deve rejeitar anúncio sem título', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .send(dadosNovoAnuncio({ titulo: '' }));

    expect(resposta.status).toBe(422);
    expect(resposta.body.message).toBe('Dados inválidos.');
    expect(resposta.body.errors).toBeInstanceOf(Array);
  });

  test('ANUNCIO-017: deve rejeitar categoria inválida', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .send(dadosNovoAnuncio({ categoria: 'PEIXE' }));

    expect(resposta.status).toBe(422);
    expect(resposta.body.message).toBe('Dados inválidos.');
  });

  test('ANUNCIO-018: deve rejeitar preço igual a zero', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .send(dadosNovoAnuncio({ preco: 0 }));

    expect(resposta.status).toBe(422);
    expect(resposta.body.message).toBe('Dados inválidos.');
  });

  test('ANUNCIO-019: deve rejeitar quantidade igual a zero', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .send(dadosNovoAnuncio({ quantidade: 0 }));

    expect(resposta.status).toBe(422);
    expect(resposta.body.message).toBe('Dados inválidos.');
  });

  test('ANUNCIO-020: deve cadastrar anúncio com imagem', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .post('/anuncios')
      .set('Cookie', cookie)
      .field('titulo', 'Picanha com imagem')
      .field('descricao', 'Produto com imagem para teste.')
      .field('categoria', 'BOVINA')
      .field('tipoCarne', 'Picanha')
      .field('quantidade', '100')
      .field('preco', '35.90')
      .field('cidade', 'São Paulo')
      .field('estado', 'SP')
      .attach('imagens', Buffer.from('imagem fictícia para teste'), {
        filename: 'picanha.png',
        contentType: 'image/png',
      });

    expect(resposta.status).toBe(201);
    expect(resposta.body.titulo).toBe('Picanha com imagem');
    expect(resposta.body.imagens).toContain('https://teste.easymeat.com/anuncio-teste.jpg');

    anunciosCriados.push(resposta.body.id);

    const imagensSalvas = await anuncioImagem.findAll({
      where: {
        anuncioId: resposta.body.id,
      },
    });

    expect(imagensSalvas).toHaveLength(1);
    expect(imagensSalvas[0].url).toBe('https://teste.easymeat.com/anuncio-teste.jpg');
    expect(imagensSalvas[0].publicId).toBe('easymeat-test/anuncio-teste');
  });

  test('ANUNCIO-021: vendedor deve atualizar o próprio anúncio', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}`)
      .set('Cookie', cookie)
      .send({
        titulo: 'Picanha atualizada',
        preco: 42.5,
      });

    expect(resposta.status).toBe(200);
    expect(resposta.body.titulo).toBe('Picanha atualizada');
    expect(Number(resposta.body.preco)).toBe(42.5);

    await novoAnuncio.reload();

    expect(novoAnuncio.titulo).toBe('Picanha atualizada');
    expect(Number(novoAnuncio.preco)).toBe(42.5);
  });

  test('ANUNCIO-022: vendedor não deve atualizar anúncio de outro usuário', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const outroVendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(outroVendedor.id);
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}`)
      .set('Cookie', cookie)
      .send({
        titulo: 'Tentativa de alteração',
      });

    expect(resposta.status).toBe(403);
    expect(resposta.body.message).toBe('Você não tem permissão para editar este anúncio.');

    await novoAnuncio.reload();

    expect(novoAnuncio.titulo).toBe('Anúncio de teste');
  });

  test('ANUNCIO-023: comprador não deve atualizar anúncio', async () => {
    const comprador = await criarUsuario('COMPRADOR');
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);
    const cookie = await autenticarUsuario(comprador.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}`)
      .set('Cookie', cookie)
      .send({
        titulo: 'Tentativa de alteração',
      });

    expect(resposta.status).toBe(403);
    expect(resposta.body.message).toBe(
      'Acesso permitido apenas para vendedores ou administradores.'
    );

    await novoAnuncio.reload();

    expect(novoAnuncio.titulo).toBe('Anúncio de teste');
  });

  test('ANUNCIO-024: deve impedir atualização sem autenticação', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);

    const resposta = await request(app).put(`/anuncios/${novoAnuncio.id}`).send({
      titulo: 'Tentativa sem autenticação',
    });

    expect(resposta.status).toBe(401);
    expect(resposta.body.message).toBe('Token não informado.');
  });

  test('ANUNCIO-025: deve retornar 404 ao atualizar anúncio inexistente', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);
    const idInexistente = require('crypto').randomUUID();

    const resposta = await request(app)
      .put(`/anuncios/${idInexistente}`)
      .set('Cookie', cookie)
      .send({
        titulo: 'Anúncio inexistente',
      });

    expect(resposta.status).toBe(404);
    expect(resposta.body.message).toBe('Anúncio não encontrado.');
  });

  test('ANUNCIO-026: deve rejeitar atualização com preço inválido', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}`)
      .set('Cookie', cookie)
      .send({
        preco: 0,
      });

    expect(resposta.status).toBe(422);
    expect(resposta.body.message).toBe('Dados inválidos.');

    await novoAnuncio.reload();

    expect(Number(novoAnuncio.preco)).toBe(35.9);
  });

  test('ANUNCIO-027: administrador deve atualizar anúncio de terceiro', async () => {
    const admin = await criarUsuario('ADMIN');
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);
    const cookie = await autenticarUsuario(admin.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}`)
      .set('Cookie', cookie)
      .send({
        titulo: 'Anúncio atualizado pelo administrador',
      });

    expect(resposta.status).toBe(200);
    expect(resposta.body.titulo).toBe('Anúncio atualizado pelo administrador');

    await novoAnuncio.reload();

    expect(novoAnuncio.titulo).toBe('Anúncio atualizado pelo administrador');
  });

  test('ANUNCIO-028: vendedor deve excluir o próprio anúncio', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id, {
      destaque: true,
    });
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app).delete(`/anuncios/${novoAnuncio.id}`).set('Cookie', cookie);

    expect(resposta.status).toBe(200);
    expect(resposta.body.message).toBe('Anúncio removido com sucesso.');

    await novoAnuncio.reload();

    expect(novoAnuncio.status).toBe('EXCLUIDO');
    expect(novoAnuncio.destaque).toBe(false);
  });

  test('ANUNCIO-029: vendedor não deve excluir anúncio de outro usuário', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const outroVendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(outroVendedor.id);
    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app).delete(`/anuncios/${novoAnuncio.id}`).set('Cookie', cookie);

    expect(resposta.status).toBe(403);
    expect(resposta.body.message).toBe('Você não tem permissão para excluir este anúncio.');

    await novoAnuncio.reload();

    expect(novoAnuncio.status).toBe('ATIVO');
  });

  test('ANUNCIO-030: comprador não deve excluir anúncio', async () => {
    const comprador = await criarUsuario('COMPRADOR');
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);
    const cookie = await autenticarUsuario(comprador.email);

    const resposta = await request(app).delete(`/anuncios/${novoAnuncio.id}`).set('Cookie', cookie);

    expect(resposta.status).toBe(403);
    expect(resposta.body.message).toBe(
      'Acesso permitido apenas para vendedores ou administradores.'
    );

    await novoAnuncio.reload();

    expect(novoAnuncio.status).toBe('ATIVO');
  });

  test('ANUNCIO-031: deve impedir exclusão sem autenticação', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);

    const resposta = await request(app).delete(`/anuncios/${novoAnuncio.id}`);

    expect(resposta.status).toBe(401);
    expect(resposta.body.message).toBe('Token não informado.');
  });

  test('ANUNCIO-032: deve retornar 404 ao excluir anúncio inexistente', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);
    const idInexistente = require('crypto').randomUUID();

    const resposta = await request(app).delete(`/anuncios/${idInexistente}`).set('Cookie', cookie);

    expect(resposta.status).toBe(404);
    expect(resposta.body.message).toBe('Anúncio não encontrado.');
  });

  test('ANUNCIO-033: administrador deve excluir anúncio de terceiro', async () => {
    const admin = await criarUsuario('ADMIN');
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id, {
      destaque: true,
    });
    const cookie = await autenticarUsuario(admin.email);

    const resposta = await request(app).delete(`/anuncios/${novoAnuncio.id}`).set('Cookie', cookie);

    expect(resposta.status).toBe(200);
    expect(resposta.body.message).toBe('Anúncio removido com sucesso.');

    await novoAnuncio.reload();

    expect(novoAnuncio.status).toBe('EXCLUIDO');
    expect(novoAnuncio.destaque).toBe(false);
  });

  test('ANUNCIO-034: anúncio excluído não deve aparecer na listagem', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id);
    const cookie = await autenticarUsuario(vendedor.email);

    const exclusao = await request(app).delete(`/anuncios/${novoAnuncio.id}`).set('Cookie', cookie);

    expect(exclusao.status).toBe(200);

    const resposta = await request(app).get('/anuncios');

    expect(resposta.status).toBe(200);

    const anuncioEncontrado = resposta.body.items.find((item) => item.id === novoAnuncio.id);

    expect(anuncioEncontrado).toBeUndefined();
  });

  test('ANUNCIO-035: vendedor deve ativar destaque do próprio anúncio', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id, {
      destaque: false,
    });

    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}/destaque`)
      .set('Cookie', cookie)
      .send({ destaque: true });

    expect(resposta.status).toBe(200);
    expect(resposta.body.message).toBe('Destaque ativado com sucesso.');
    expect(resposta.body.anuncio.destaque).toBe(true);

    await novoAnuncio.reload();
    expect(novoAnuncio.destaque).toBe(true);
  });

  test('ANUNCIO-036: vendedor deve remover destaque do próprio anúncio', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id, {
      destaque: true,
    });

    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}/destaque`)
      .set('Cookie', cookie)
      .send({ destaque: false });

    expect(resposta.status).toBe(200);
    expect(resposta.body.message).toBe('Destaque removido com sucesso.');
    expect(resposta.body.anuncio.destaque).toBe(false);

    await novoAnuncio.reload();
    expect(novoAnuncio.destaque).toBe(false);
  });

  test('ANUNCIO-037: vendedor não deve alterar destaque de anúncio de terceiro', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const outroVendedor = await criarUsuario('VENDEDOR');

    const novoAnuncio = await criarAnuncio(outroVendedor.id, {
      destaque: false,
    });

    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}/destaque`)
      .set('Cookie', cookie)
      .send({ destaque: true });

    expect(resposta.status).toBe(403);

    await novoAnuncio.reload();
    expect(novoAnuncio.destaque).toBe(false);
  });

  test('ANUNCIO-038: comprador não deve alterar destaque de anúncio', async () => {
    const comprador = await criarUsuario('COMPRADOR');
    const vendedor = await criarUsuario('VENDEDOR');

    const novoAnuncio = await criarAnuncio(vendedor.id, {
      destaque: false,
    });

    const cookie = await autenticarUsuario(comprador.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}/destaque`)
      .set('Cookie', cookie)
      .send({ destaque: true });

    expect(resposta.status).toBe(403);

    await novoAnuncio.reload();
    expect(novoAnuncio.destaque).toBe(false);
  });

  test('ANUNCIO-039: deve impedir alteração de destaque sem autenticação', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id, {
      destaque: false,
    });

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}/destaque`)
      .send({ destaque: true });

    expect(resposta.status).toBe(401);

    await novoAnuncio.reload();
    expect(novoAnuncio.destaque).toBe(false);
  });

  test('ANUNCIO-040: deve retornar 404 ao alterar destaque de anúncio inexistente', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const cookie = await autenticarUsuario(vendedor.email);

    const idInexistente = require('crypto').randomUUID();

    const resposta = await request(app)
      .put(`/anuncios/${idInexistente}/destaque`)
      .set('Cookie', cookie)
      .send({ destaque: true });

    expect(resposta.status).toBe(404);
    expect(resposta.body.message).toBe('Anúncio não encontrado.');
  });

  test('ANUNCIO-041: não deve permitir alterar destaque de anúncio excluído', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const novoAnuncio = await criarAnuncio(vendedor.id, {
      status: 'EXCLUIDO',
      destaque: false,
    });

    const cookie = await autenticarUsuario(vendedor.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}/destaque`)
      .set('Cookie', cookie)
      .send({ destaque: true });

    expect(resposta.status).toBe(404);
    expect(resposta.body.message).toBe('Anúncio não encontrado.');

    await novoAnuncio.reload();
    expect(novoAnuncio.destaque).toBe(false);
  });

  test('ANUNCIO-042: administrador deve alterar destaque de anúncio de terceiro', async () => {
    const vendedor = await criarUsuario('VENDEDOR');
    const administrador = await criarUsuario('ADMIN');

    const novoAnuncio = await criarAnuncio(vendedor.id, {
      destaque: false,
    });

    const cookie = await autenticarUsuario(administrador.email);

    const resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}/destaque`)
      .set('Cookie', cookie)
      .send({ destaque: true });

    expect(resposta.status).toBe(200);
    expect(resposta.body.message).toBe('Destaque ativado com sucesso.');
    expect(resposta.body.anuncio.destaque).toBe(true);

    await novoAnuncio.reload();
    expect(novoAnuncio.destaque).toBe(true);
  });

  
test('ANUNCIO-043: deve substituir a imagem existente por uma nova', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  // Cria a imagem antiga diretamente no banco.
  const imagemAntiga = await anuncioImagem.create({
    anuncioId: novoAnuncio.id,
    url: 'https://teste.easymeat.com/imagem-antiga.jpg',
    publicId: 'easymeat-test/imagem-antiga',
    ordem: 0,
  });

  // Limpa o histórico dos mocks.
  removerImagem.mockClear();
  uploadImagem.mockClear();

  // Define o retorno específico deste teste.
  uploadImagem.mockResolvedValue({
    url: 'https://teste.easymeat.com/anuncio-novo-043.jpg',
    publicId: 'easymeat-test/anuncio-novo-043',
  });

  const resposta = await request(app)
    .put(`/anuncios/${novoAnuncio.id}`)
    .set('Cookie', cookie)
    .field('titulo', 'Anúncio com imagem substituída')
    .attach('imagens', Buffer.from('nova imagem'), 'nova-imagem.jpg');

  // Verifica a resposta da API.
  expect(resposta.status).toBe(200);
  expect(resposta.body.titulo).toBe('Anúncio com imagem substituída');

  // Verifica as chamadas ao Cloudinary.
  expect(uploadImagem).toHaveBeenCalledTimes(1);
  expect(removerImagem).toHaveBeenCalledTimes(1);

  expect(removerImagem).toHaveBeenCalledWith(
    imagemAntiga.publicId,
    imagemAntiga.url
  );

  // Consulta as imagens persistidas no banco.
  const imagensAtuais = await anuncioImagem.findAll({
    where: { anuncioId: novoAnuncio.id },
  });

  expect(imagensAtuais).toHaveLength(1);

  expect(imagensAtuais[0].url).toBe(
    'https://teste.easymeat.com/anuncio-novo-043.jpg'
  );

  expect(imagensAtuais[0].publicId).toBe(
    'easymeat-test/anuncio-novo-043'
  );
});

test('ANUNCIO-044: deve substituir todas as imagens existentes por novas imagens', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  // Cria duas imagens antigas diretamente no banco.
  await anuncioImagem.bulkCreate([
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-antiga-1.jpg',
      publicId: 'easymeat-test/imagem-antiga-1',
      ordem: 0,
    },
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-antiga-2.jpg',
      publicId: 'easymeat-test/imagem-antiga-2',
      ordem: 1,
    },
  ]);

  // Limpa o histórico dos mocks.
  removerImagem.mockClear();
  uploadImagem.mockClear();

  // Define os retornos específicos das duas novas imagens.
  uploadImagem
    .mockResolvedValueOnce({
      url: 'https://teste.easymeat.com/anuncio-novo-044-1.jpg',
      publicId: 'easymeat-test/anuncio-novo-044-1',
    })
    .mockResolvedValueOnce({
      url: 'https://teste.easymeat.com/anuncio-novo-044-2.jpg',
      publicId: 'easymeat-test/anuncio-novo-044-2',
    });

  const resposta = await request(app)
    .put(`/anuncios/${novoAnuncio.id}`)
    .set('Cookie', cookie)
    .field('titulo', 'Anúncio com duas imagens novas')
    .attach('imagens', Buffer.from('nova imagem 1'), 'nova-imagem-1.jpg')
    .attach('imagens', Buffer.from('nova imagem 2'), 'nova-imagem-2.jpg');

  // Verifica a resposta da API.
  expect(resposta.status).toBe(200);

  // Verifica as chamadas ao Cloudinary.
  expect(uploadImagem).toHaveBeenCalledTimes(2);
  expect(removerImagem).toHaveBeenCalledTimes(2);

  // Consulta as imagens persistidas no banco.
  const imagensAtuais = await anuncioImagem.findAll({
    where: { anuncioId: novoAnuncio.id },
    order: [['ordem', 'ASC']],
  });

  expect(imagensAtuais).toHaveLength(2);

  expect(imagensAtuais[0].url).toBe(
    'https://teste.easymeat.com/anuncio-novo-044-1.jpg'
  );

  expect(imagensAtuais[1].url).toBe(
    'https://teste.easymeat.com/anuncio-novo-044-2.jpg'
  );

  expect(imagensAtuais[0].publicId).toBe(
    'easymeat-test/anuncio-novo-044-1'
  );

  expect(imagensAtuais[1].publicId).toBe(
    'easymeat-test/anuncio-novo-044-2'
  );
});

test('ANUNCIO-045: deve preservar imagens existentes ao atualizar sem enviar novas imagens', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  // Cria uma imagem existente diretamente no banco.
  const imagemExistente = await anuncioImagem.create({
    anuncioId: novoAnuncio.id,
    url: 'https://teste.easymeat.com/imagem-preservada.jpg',
    publicId: 'easymeat-test/imagem-preservada',
    ordem: 0,
  });

  // Limpa o histórico dos mocks.
  removerImagem.mockClear();
  uploadImagem.mockClear();

  const resposta = await request(app)
    .put(`/anuncios/${novoAnuncio.id}`)
    .set('Cookie', cookie)
    .send({
      titulo: 'Anúncio atualizado sem trocar imagem',
    });

  // Verifica a resposta da API.
  expect(resposta.status).toBe(200);

  expect(resposta.body.titulo).toBe(
    'Anúncio atualizado sem trocar imagem'
  );

  // Nenhuma operação de imagem deve ser executada.
  expect(uploadImagem).not.toHaveBeenCalled();
  expect(removerImagem).not.toHaveBeenCalled();

  // Consulta as imagens persistidas no banco.
  const imagensAtuais = await anuncioImagem.findAll({
    where: { anuncioId: novoAnuncio.id },
  });

  expect(imagensAtuais).toHaveLength(1);

  expect(imagensAtuais[0].id).toBe(imagemExistente.id);
  expect(imagensAtuais[0].url).toBe(imagemExistente.url);
  expect(imagensAtuais[0].publicId).toBe(imagemExistente.publicId);
});


test('ANUNCIO-046: deve preservar as imagens ao excluir logicamente um anúncio', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  const imagensOriginais = await anuncioImagem.bulkCreate([
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-exclusao-1.jpg',
      publicId: 'easymeat-test/imagem-exclusao-1',
      ordem: 0,
    },
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-exclusao-2.jpg',
      publicId: 'easymeat-test/imagem-exclusao-2',
      ordem: 1,
    },
  ]);

  removerImagem.mockClear();

  const resposta = await request(app)
    .delete(`/anuncios/${novoAnuncio.id}`)
    .set('Cookie', cookie);

  expect(resposta.status).toBe(200);

  const anuncioAtualizado = await anuncio.findByPk(novoAnuncio.id);

  expect(anuncioAtualizado.status).toBe('EXCLUIDO');
  expect(anuncioAtualizado.destaque).toBe(false);

  expect(removerImagem).not.toHaveBeenCalled();

  const imagensAtuais = await anuncioImagem.findAll({
    where: { anuncioId: novoAnuncio.id },
    order: [['ordem', 'ASC']],
  });

  expect(imagensAtuais).toHaveLength(2);

  expect(imagensAtuais[0].id).toBe(imagensOriginais[0].id);
  expect(imagensAtuais[0].url).toBe(imagensOriginais[0].url);
  expect(imagensAtuais[0].publicId).toBe(imagensOriginais[0].publicId);

  expect(imagensAtuais[1].id).toBe(imagensOriginais[1].id);
  expect(imagensAtuais[1].url).toBe(imagensOriginais[1].url);
  expect(imagensAtuais[1].publicId).toBe(imagensOriginais[1].publicId);
});


test('ANUNCIO-047: deve preservar imagens antigas quando um novo upload falhar', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  const imagensAntigas = await anuncioImagem.bulkCreate([
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-antiga-047-1.jpg',
      publicId: 'easymeat-test/imagem-antiga-047-1',
      ordem: 0,
    },
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-antiga-047-2.jpg',
      publicId: 'easymeat-test/imagem-antiga-047-2',
      ordem: 1,
    },
  ]);

  uploadImagem.mockClear();
  removerImagem.mockClear();

  // Primeiro upload funciona; segundo upload falha.
  uploadImagem
    .mockResolvedValueOnce({
      url: 'https://teste.easymeat.com/imagem-nova-047.jpg',
      publicId: 'easymeat-test/imagem-nova-047',
    })
    .mockRejectedValueOnce(new Error('Falha simulada no upload'));

  const resposta = await request(app)
    .put(`/anuncios/${novoAnuncio.id}`)
    .set('Cookie', cookie)
    .field('titulo', 'Anúncio com falha no upload')
    .attach('imagens', Buffer.from('nova imagem 1'), 'nova-imagem-1.jpg')
    .attach('imagens', Buffer.from('nova imagem 2'), 'nova-imagem-2.jpg');

  expect(resposta.status).toBe(500);

  expect(uploadImagem).toHaveBeenCalledTimes(2);

  // A imagem nova que chegou a ser registrada deve ser compensada.
  expect(removerImagem).toHaveBeenCalledTimes(1);
  expect(removerImagem).toHaveBeenCalledWith(
    'easymeat-test/imagem-nova-047',
    'https://teste.easymeat.com/imagem-nova-047.jpg'
  );

  const anuncioAtual = await anuncio.findByPk(novoAnuncio.id);

  expect(anuncioAtual.titulo).toBe(novoAnuncio.titulo);

  const imagensAtuais = await anuncioImagem.findAll({
    where: { anuncioId: novoAnuncio.id },
    order: [['ordem', 'ASC']],
  });

  expect(imagensAtuais).toHaveLength(2);

  expect(imagensAtuais[0].id).toBe(imagensAntigas[0].id);
  expect(imagensAtuais[0].url).toBe(imagensAntigas[0].url);
  expect(imagensAtuais[0].publicId).toBe(imagensAntigas[0].publicId);

  expect(imagensAtuais[1].id).toBe(imagensAntigas[1].id);
  expect(imagensAtuais[1].url).toBe(imagensAntigas[1].url);
  expect(imagensAtuais[1].publicId).toBe(imagensAntigas[1].publicId);
});


test('ANUNCIO-048: deve remover imagem do Cloudinary quando falhar a criação do registro no banco', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  const imagensAntigas = await anuncioImagem.bulkCreate([
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-antiga-048-1.jpg',
      publicId: 'easymeat-test/imagem-antiga-048-1',
      ordem: 0,
    },
    {
      anuncioId: novoAnuncio.id,
      url: 'https://teste.easymeat.com/imagem-antiga-048-2.jpg',
      publicId: 'easymeat-test/imagem-antiga-048-2',
      ordem: 1,
    },
  ]);

  uploadImagem.mockClear();
  removerImagem.mockClear();

  uploadImagem.mockResolvedValueOnce({
    url: 'https://teste.easymeat.com/imagem-nova-048.jpg',
    publicId: 'easymeat-test/imagem-nova-048',
  });

  // Simula uma falha na criação do registro no PostgreSQL.
  const spyCriarImagem = jest
    .spyOn(anuncioImagem, 'create')
    .mockRejectedValueOnce(new Error('Falha simulada ao salvar imagem no banco'));

  const resposta = await request(app)
    .put(`/anuncios/${novoAnuncio.id}`)
    .set('Cookie', cookie)
    .field('titulo', 'Anúncio com falha ao salvar imagem')
    .attach('imagens', Buffer.from('nova imagem 048'), 'nova-imagem-048.jpg');

  spyCriarImagem.mockRestore();

  expect(resposta.status).toBe(500);

  expect(uploadImagem).toHaveBeenCalledTimes(1);

  expect(removerImagem).toHaveBeenCalledTimes(1);
  expect(removerImagem).toHaveBeenCalledWith(
    'easymeat-test/imagem-nova-048',
    'https://teste.easymeat.com/imagem-nova-048.jpg'
  );

  const anuncioAtual = await anuncio.findByPk(novoAnuncio.id);
  expect(anuncioAtual.titulo).toBe(novoAnuncio.titulo);

  const imagensAtuais = await anuncioImagem.findAll({
    where: { anuncioId: novoAnuncio.id },
    order: [['ordem', 'ASC']],
  });

  expect(imagensAtuais).toHaveLength(2);

  expect(imagensAtuais[0].id).toBe(imagensAntigas[0].id);
  expect(imagensAtuais[0].url).toBe(imagensAntigas[0].url);
  expect(imagensAtuais[0].publicId).toBe(imagensAntigas[0].publicId);

  expect(imagensAtuais[1].id).toBe(imagensAntigas[1].id);
  expect(imagensAtuais[1].url).toBe(imagensAntigas[1].url);
  expect(imagensAtuais[1].publicId).toBe(imagensAntigas[1].publicId);
});


test('ANUNCIO-049: deve preservar imagem antiga no banco quando falhar sua remoção no Cloudinary', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  // Cria uma imagem antiga diretamente no banco.
  const imagemAntiga = await anuncioImagem.create({
    anuncioId: novoAnuncio.id,
    url: 'https://teste.easymeat.com/imagem-antiga-049.jpg',
    publicId: 'easymeat-test/imagem-antiga-049',
    ordem: 0,
  });

  uploadImagem.mockClear();
  removerImagem.mockClear();

  // Define o retorno do novo upload.
  uploadImagem.mockResolvedValueOnce({
    url: 'https://teste.easymeat.com/imagem-nova-049.jpg',
    publicId: 'easymeat-test/imagem-nova-049',
  });

  // Simula falha na remoção da imagem antiga.
  removerImagem.mockRejectedValueOnce(
    new Error('Falha simulada ao remover imagem antiga do Cloudinary')
  );

  const resposta = await request(app)
    .put(`/anuncios/${novoAnuncio.id}`)
    .set('Cookie', cookie)
    .field('titulo', 'Anúncio atualizado com falha na remoção')
    .attach('imagens', Buffer.from('nova imagem 049'), 'nova-imagem-049.jpg');

  // A atualização deve ser concluída.
  expect(resposta.status).toBe(200);
  expect(resposta.body.titulo).toBe(
    'Anúncio atualizado com falha na remoção'
  );

  // Verifica o upload e a tentativa de remoção.
  expect(uploadImagem).toHaveBeenCalledTimes(1);
  expect(removerImagem).toHaveBeenCalledTimes(1);

  expect(removerImagem).toHaveBeenCalledWith(
    imagemAntiga.publicId,
    imagemAntiga.url
  );

  // Consulta as imagens persistidas no PostgreSQL.
  const imagensAtuais = await anuncioImagem.findAll({
    where: { anuncioId: novoAnuncio.id },
    order: [['ordem', 'ASC']],
  });

  // As duas referências devem continuar no banco.
  expect(imagensAtuais).toHaveLength(2);

  // A imagem antiga deve ser preservada.
  expect(imagensAtuais).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: imagemAntiga.id,
        url: imagemAntiga.url,
        publicId: imagemAntiga.publicId,
      }),
    ])
  );

  // A imagem nova também deve estar registrada.
  expect(imagensAtuais).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        url: 'https://teste.easymeat.com/imagem-nova-049.jpg',
        publicId: 'easymeat-test/imagem-nova-049',
      }),
    ])
  );
});


test('ANUNCIO-050: deve preservar registro da imagem nova quando falhar o salvamento do anúncio e sua remoção no Cloudinary', async () => {
  const vendedor = await criarUsuario('VENDEDOR');
  const novoAnuncio = await criarAnuncio(vendedor.id);

  const cookie = await autenticarUsuario(vendedor.email);

  uploadImagem.mockClear();
  removerImagem.mockClear();

  // Simula o upload de uma nova imagem.
  uploadImagem.mockResolvedValueOnce({
    url: 'https://teste.easymeat.com/imagem-nova-050.jpg',
    publicId: 'easymeat-test/imagem-nova-050',
  });

  // Simula falha na remoção da imagem nova no Cloudinary.
  removerImagem.mockRejectedValueOnce(
    new Error('Falha simulada ao remover imagem nova do Cloudinary')
  );

  // Simula falha ao salvar os dados do anúncio no PostgreSQL.
  const spySalvarAnuncio = jest
    .spyOn(anuncio.prototype, 'save')
    .mockRejectedValueOnce(
      new Error('Falha simulada ao salvar anúncio no banco')
    );

  let resposta;

  try {
    resposta = await request(app)
      .put(`/anuncios/${novoAnuncio.id}`)
      .set('Cookie', cookie)
      .field('titulo', 'Título que não deve ser salvo')
      .attach(
        'imagens',
        Buffer.from('nova imagem 050'),
        'nova-imagem-050.jpg'
      );
  } finally {
    spySalvarAnuncio.mockRestore();
  }

  // A API deve informar que a atualização falhou.
  expect(resposta.status).toBe(500);

  // Verifica se o upload e a tentativa de remoção ocorreram.
  expect(uploadImagem).toHaveBeenCalledTimes(1);
  expect(removerImagem).toHaveBeenCalledTimes(1);

  expect(removerImagem).toHaveBeenCalledWith(
    'easymeat-test/imagem-nova-050',
    'https://teste.easymeat.com/imagem-nova-050.jpg'
  );

  // Consulta o registro da imagem diretamente no PostgreSQL.
  const imagemPersistida = await anuncioImagem.findOne({
    where: {
      anuncioId: novoAnuncio.id,
      publicId: 'easymeat-test/imagem-nova-050',
    },
  });

  // O registro deve permanecer porque a remoção física falhou.
  expect(imagemPersistida).not.toBeNull();

  expect(imagemPersistida.url).toBe(
    'https://teste.easymeat.com/imagem-nova-050.jpg'
  );

  // Confirma que os dados do anúncio não foram atualizados.
  const anuncioAtualizado = await anuncio.findByPk(novoAnuncio.id);

  expect(anuncioAtualizado.titulo).toBe('Anúncio de teste');
});


});
