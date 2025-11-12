require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const app = express();
app.use(cors());
app.use(express.json());

// Envíos de correo
const nodemailer = require('nodemailer');

// Almacenamiento en memoria para los códigos de restablecimiento: { email: { code, expires, role, identifier } }
const resetStore = {};

// Crear el transporter cuando las variables de entorno SMTP estén disponibles
let transporter = null;
if (process.env.SMTP_HOST && process.env.SMTP_USER) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
}

// ==========================
// Pool de conexiones a MySQL
// ==========================
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'collservice',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  charset: 'utf8mb4'
});

// ✅ FUNCIÓN DE PRUEBA DE CONEXIÓN
async function testDatabaseConnection() {
  try {
    const connection = await pool.getConnection();
    console.log('✅ CONEXIÓN A MYSQL EXITOSA');
    connection.release();
    
    // Verificar si la base de datos existe
    const [databases] = await pool.query('SHOW DATABASES LIKE ?', [process.env.DB_NAME || 'collservice']);
    if (databases.length === 0) {
      console.log('❌ LA BASE DE DATOS NO EXISTE. Creándola...');
      await pool.query(`CREATE DATABASE IF NOT EXISTS ${process.env.DB_NAME || 'collservice'}`);
      console.log('✅ BASE DE DATOS CREADA');
    }
    
    return true;
  } catch (error) {
    console.log('❌ ERROR DE CONEXIÓN A MYSQL:');
    console.log('   - Verifica que MySQL esté RUNNING en XAMPP');
    console.log('   - Verifica que phpMyAdmin funcione en http://localhost/phpmyadmin');
    console.log('   - Error detallado:', error.message);
    return false;
  }
}

// ✅ INICIALIZACIÓN DE BASE DE DATOS
async function initializeDatabase() {
  const connected = await testDatabaseConnection();
  if (!connected) {
    console.log('🛑 NO SE PUEDE INICIAR EL SERVIDOR SIN CONEXIÓN A LA BASE DE DATOS');
    process.exit(1);
  }

  try {
    // Crear tabla password_resets
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS password_resets (
        id INT AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        code VARCHAR(12) NOT NULL,
        expires_at BIGINT NOT NULL,
        role VARCHAR(50),
        identifier VARCHAR(255),
        used TINYINT(1) DEFAULT 0,
        created_at BIGINT NOT NULL,
        INDEX(email),
        INDEX(code),
        INDEX(expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    console.log('✅ Tabla password_resets verificada/creada');

    // Crear tabla ratings
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS ratings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id VARCHAR(128) NOT NULL,
        voter_id VARCHAR(128) NOT NULL,
        rating TINYINT NOT NULL,
        comment TEXT DEFAULT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT DEFAULT NULL,
        UNIQUE KEY unique_vote (employee_id, voter_id),
        INDEX(employee_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    console.log('✅ Tabla ratings verificada/creada');

  } catch (err) {
    console.error('Error creando tablas:', err);
  }
}

// Ejecutar inicialización
initializeDatabase();

// ==========================
// Ruta de prueba
// ==========================
app.get('/api/ping', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT 1 + 1 AS result');
    res.json({ ok: true, db: rows[0].result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==========================
// Registro de Administrador
// ==========================
app.post('/api/administradores/registro', async (req, res) => {
  try {
    const { nombre, correo, telefono, usuario_admin, contrasena, cargo, area, tipo_acceso } = req.body;

    if (!usuario_admin || !nombre || !correo || !contrasena || !cargo || !area) {
      return res.status(400).json({ error: 'Faltan campos obligatorios. Por favor complete: usuario, nombre, correo, contraseña, cargo y área.' });
    }

    const hashed = await bcrypt.hash(contrasena, 10);

    const sql = `
      INSERT INTO administrador (
        documento_admin,
        nombre_admin,
        telefono_admin,
        cargo,
        area,
        nivel_acceso,
        correo_admin,
        contraseña_admin
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `;

    await pool.execute(sql, [
      usuario_admin,
      nombre,
      telefono || null,
      cargo,
      area,
      tipo_acceso,
      correo,
      hashed
    ]);

    return res.json({ mensaje: 'Administrador registrado con éxito ✅' });
  } catch (err) {
    console.error('ERROR DETALLADO:', err);
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Documento o correo ya registrado' });
    }
    return res.status(500).json({ error: err.message });
  }
});

// ==========================
// Registro de Cliente - VERSIÓN MEJORADA CON DEBUG
// ==========================
app.post('/api/clientes/registro', async (req, res) => {
  try {
    console.log('📨 DATOS RECIBIDOS EN BACKEND:', req.body);
    
    const {
      documento_cliente,
      nombre_cliente,
      apellido_cliente,
      direccion_cliente,
      telefono_cliente,
      correo_cliente,
      contrasena,
      historial_servicios
    } = req.body;

    // Debug: verificar qué campos llegan
    console.log('🔍 CAMPOS RECIBIDOS:');
    console.log('- documento_cliente:', documento_cliente);
    console.log('- nombre_cliente:', nombre_cliente);
    console.log('- apellido_cliente:', apellido_cliente);
    console.log('- correo_cliente:', correo_cliente);
    console.log('- contrasena:', contrasena ? '***' : 'NO LLEGA');

    // Validaciones básicas
    if (!documento_cliente) {
      return res.status(400).json({ error: 'El documento es obligatorio' });
    }
    if (!nombre_cliente) {
      return res.status(400).json({ error: 'El nombre es obligatorio' });
    }
    if (!apellido_cliente) {
      return res.status(400).json({ error: 'El apellido es obligatorio' });
    }
    if (!correo_cliente) {
      return res.status(400).json({ error: 'El correo es obligatorio' });
    }
    if (!contrasena) {
      return res.status(400).json({ error: 'La contraseña es obligatoria' });
    }

    // Validar formato de email
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(correo_cliente)) {
      return res.status(400).json({ error: 'Formato de correo electrónico inválido' });
    }

    // Encriptar contraseña
    const hashedPassword = await bcrypt.hash(contrasena, 10);
    console.log('🔐 Contraseña encriptada correctamente');

    const sql = `
      INSERT INTO cliente (
        documento_cliente,
        nombre_cliente,
        apellido_cliente,
        direccion_cliente,
        telefono_cliente,
        correo_cliente,
        contrasena,
        historial_servicios
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `;

    console.log('🚀 EJECUTANDO SQL:', sql);
    console.log('📊 CON PARÁMETROS:', [
      documento_cliente,
      nombre_cliente,
      apellido_cliente,
      direccion_cliente || null,
      telefono_cliente || null,
      correo_cliente,
      '***', // No mostrar password en logs
      historial_servicios || null
    ]);

    const [result] = await pool.execute(sql, [
      documento_cliente,
      nombre_cliente,
      apellido_cliente,
      direccion_cliente || null,
      telefono_cliente || null,
      correo_cliente,
      hashedPassword,
      historial_servicios || null
    ]);

    console.log('✅ REGISTRO EXITOSO. ID insertado:', result.insertId);

    return res.json({ 
      mensaje: 'Cliente registrado con éxito ✅',
      datos: {
        documento: documento_cliente,
        nombre: `${nombre_cliente} ${apellido_cliente}`,
        correo: correo_cliente
      }
    });

  } catch (err) {
    console.error('❌ ERROR EN REGISTRO CLIENTE:');
    console.error('Código de error:', err.code);
    console.error('Mensaje de error:', err.message);
    console.error('SQL State:', err.sqlState);
    console.error('Stack completo:', err.stack);
    
    // Manejar errores específicos de MySQL
    if (err.code === 'ER_DUP_ENTRY') {
      if (err.message.includes('documento_cliente')) {
        return res.status(409).json({ error: 'El número de documento ya está registrado' });
      }
      if (err.message.includes('correo_cliente')) {
        return res.status(409).json({ error: 'El correo electrónico ya está registrado' });
      }
      return res.status(409).json({ error: 'El documento o correo ya están registrados' });
    }

    if (err.code === 'ER_NO_SUCH_TABLE') {
      return res.status(500).json({ error: 'Error: La tabla cliente no existe en la base de datos' });
    }

    if (err.code === 'ER_ACCESS_DENIED_ERROR') {
      return res.status(500).json({ error: 'Error de acceso a la base de datos' });
    }
    
    return res.status(500).json({ error: 'Error interno del servidor: ' + err.message });
  }
});

// ==========================
// Registro de Empleado
// ==========================
app.post('/api/empleadas/registro', async (req, res) => {
  try {
    const {
      documento_empleado,
      nombre_empleado,
      apellido_empleado,
      telefono_empleado,
      direccion_empleado,
      perfil_laboral,
      experiencia_laboral,
      servicios_realizados,
      disponibilidad,
      correo_empleado,
      contrasena_empleado
    } = req.body;

    if (!documento_empleado || !nombre_empleado || !apellido_empleado || !correo_empleado || !contrasena_empleado) {
      return res.status(400).json({ error: 'Faltan campos obligatorios.' });
    }

    const hashed = await bcrypt.hash(contrasena_empleado, 10);

    const sql = `
      INSERT INTO empleado (
        documento_empleado,
        nombre_empleado,
        apellido_empleado,
        telefono_empleado,
        direccion_empleado,
        perfil_laboral,
        experiencia_laboral,
        servicios_realizados,
        disponibilidad,
        correo_empleado,
        contrasena_empleado
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    await pool.execute(sql, [
      documento_empleado,
      nombre_empleado,
      apellido_empleado,
      telefono_empleado || null,
      direccion_empleado || null,
      perfil_laboral || null,
      experiencia_laboral || null,
      servicios_realizados || null,
      disponibilidad || null,
      correo_empleado,
      hashed
    ]);

    res.json({ mensaje: 'Empleado registrado con éxito ✅' });

  } catch (err) {
    console.error(err);
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Documento o correo ya registrado' });
    }
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// ==========================
// Login 
// ==========================
app.post('/api/login', async (req, res) => {
  try {
    const { correo, contrasena } = req.body;

    if (!correo || !contrasena) {
      return res.status(400).json({ error: "Correo y contraseña son obligatorios" });
    }

    // 1. Buscar en Administradores
    let [rows] = await pool.query("SELECT correo_admin AS correo, contraseña_admin AS password, nivel_acceso AS rol FROM administrador WHERE correo_admin = ?", [correo]);
    
    if (rows.length === 0) {
      // 2. Buscar en Empleados
      [rows] = await pool.query("SELECT correo_empleado AS correo, contrasena_empleado AS password, 'empleado' AS rol FROM empleado WHERE correo_empleado = ?", [correo]);
    }

    if (rows.length === 0) {
      // 3. Buscar en Clientes
      [rows] = await pool.query("SELECT correo_cliente AS correo, contrasena AS password, 'cliente' AS rol FROM cliente WHERE correo_cliente = ?", [correo]);
    }

    if (rows.length === 0) {
      return res.status(401).json({ error: "Usuario no encontrado" });
    }

    const usuario = rows[0];

    // Comparar contraseñas con bcrypt
    const match = await bcrypt.compare(contrasena, usuario.password);
    if (!match) {
      return res.status(401).json({ error: "Contraseña incorrecta" });
    }

    // Respuesta OK
    res.json({ mensaje: "✅ Login exitoso", rol: usuario.rol });
  } catch (err) {
    console.error("Error en login:", err);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// ==========================
// Puntos finales de recuperación de contraseña
// ==========================

// Solicitar código de recuperación
app.post('/api/password/recover', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email requerido' });

    // Buscar en los tres tipos
    let role = null;
    let identifier = null; // documento or id to identify user

    const [admins] = await pool.query('SELECT documento_admin AS id, correo_admin AS correo FROM administrador WHERE correo_admin = ?', [email]);
    if (admins.length > 0) { role = 'admin'; identifier = admins[0].id; }

    const [empleados] = await pool.query('SELECT documento_empleado AS id, correo_empleado AS correo FROM empleado WHERE correo_empleado = ?', [email]);
    if (!role && empleados.length > 0) { role = 'empleado'; identifier = empleados[0].id; }

    const [clientes] = await pool.query('SELECT documento_cliente AS id, correo_cliente AS correo FROM cliente WHERE correo_cliente = ?', [email]);
    if (!role && clientes.length > 0) { role = 'cliente'; identifier = clientes[0].id; }

    if (!role) return res.status(404).json({ error: 'Email no registrado' });

    // generar código 6 dígitos
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expires = Date.now() + 15 * 60 * 1000; // 15 min
    // Persistir en la tabla password_resets
    try {
      await pool.execute(
        'INSERT INTO password_resets (email, code, expires_at, role, identifier, used, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
        [email, code, expires, role, identifier, Date.now()]
      );
    } catch (dbErr) {
      console.error('Error saving reset token:', dbErr);
    }

    // intentar enviar email si transporter configurado
    if (transporter) {
      const mailOptions = {
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: email,
        subject: 'Código para recuperar contraseña - Coll Service',
        text: `Tu código para recuperar la contraseña es: ${code} (válido 15 minutos)`
      };
      try {
        await transporter.sendMail(mailOptions);
      } catch (mailErr) {
        console.error('Error enviando email:', mailErr);
        // no fallamos la petición, devolvemos el código en response en entorno de desarrollo
        if (process.env.NODE_ENV !== 'production') return res.json({ ok: true, debugCode: code });
      }
    } else {
      // no hay transporter configurado, en desarrollo devolvemos el código para pruebas
      if (process.env.NODE_ENV !== 'production') return res.json({ ok: true, debugCode: code });
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error('recover error', err);
    return res.status(500).json({ error: 'Error interno' });
  }
});

// Verificar código
app.post('/api/password/verify', async (req, res) => {
  try {
    const { email, code } = req.body;
    if (!email || !code) return res.status(400).json({ error: 'Email y código son requeridos' });
    const [rows] = await pool.query('SELECT * FROM password_resets WHERE email = ? AND used = 0 ORDER BY created_at DESC LIMIT 1', [email]);
    if (!rows || rows.length === 0) return res.status(400).json({ error: 'No hay solicitud de recuperación para este email' });
    const rec = rows[0];
    if (Date.now() > rec.expires_at) {
      // marcar como usado/invalidado
      await pool.execute('UPDATE password_resets SET used = 1 WHERE id = ?', [rec.id]);
      return res.status(400).json({ error: 'Código expirado' });
    }
    if (String(rec.code) !== String(code)) return res.status(400).json({ error: 'Código incorrecto' });
    return res.json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Error interno' });
  }
});

// Restablecer contraseña
app.post('/api/password/reset', async (req, res) => {
  try {
    const { email, code, newPassword } = req.body;
    if (!email || !code || !newPassword) return res.status(400).json({ error: 'Email, código y nueva contraseña requeridos' });
    const [rows] = await pool.query('SELECT * FROM password_resets WHERE email = ? AND used = 0 ORDER BY created_at DESC LIMIT 1', [email]);
    if (!rows || rows.length === 0) return res.status(400).json({ error: 'No hay solicitud de recuperación para este email' });
    const rec = rows[0];
    if (Date.now() > rec.expires_at) { await pool.execute('UPDATE password_resets SET used = 1 WHERE id = ?', [rec.id]); return res.status(400).json({ error: 'Código expirado' }); }
    if (String(rec.code) !== String(code)) return res.status(400).json({ error: 'Código incorrecto' });

    const hashed = await bcrypt.hash(newPassword, 10);
    if (rec.role === 'admin') {
      await pool.execute('UPDATE administrador SET contraseña_admin = ? WHERE correo_admin = ?', [hashed, email]);
    } else if (rec.role === 'empleado') {
      await pool.execute('UPDATE empleado SET contrasena_empleado = ? WHERE correo_empleado = ?', [hashed, email]);
    } else if (rec.role === 'cliente') {
      await pool.execute('UPDATE cliente SET contrasena = ? WHERE correo_cliente = ?', [hashed, email]);
    }

    await pool.execute('UPDATE password_resets SET used = 1 WHERE id = ?', [rec.id]);
    return res.json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Error interno' });
  }
});

// ==========================
// Puntos finales de valoraciones
// ==========================

// Obtener resumen de valoraciones y, opcionalmente, la valoración propia del usuario
app.get('/api/ratings/:employeeId', async (req, res) => {
  try {
    const { employeeId } = req.params;
    const voterId = req.query.voterId || null;

    const [rows] = await pool.query('SELECT rating, voter_id, comment FROM ratings WHERE employee_id = ?', [employeeId]);
    const count = rows.length;
    const avg = count ? (rows.reduce((s, r) => s + r.rating, 0) / count) : 0;
    let userRating = null;
    if (voterId) {
      const found = rows.find(r => r.voter_id === voterId);
      if (found) userRating = found.rating;
    }

    return res.json({ ok: true, avg: Math.round(avg * 10) / 10, count, userRating, history: rows.slice(-10).map(r => ({ rating: r.rating, comment: r.comment })) });
  } catch (err) {
    console.error('ratings GET error', err);
    return res.status(500).json({ error: 'Error interno' });
  }
});

// Crear/actualizar valoración (upsert) por voterId
app.post('/api/ratings', async (req, res) => {
  try {
    const { employeeId, rating, voterId, comment } = req.body;
    if (!employeeId || !rating || !voterId) return res.status(400).json({ error: 'employeeId, rating y voterId son requeridos' });

    const now = Date.now();
    // Try update first
    const [updated] = await pool.execute('UPDATE ratings SET rating = ?, comment = ?, updated_at = ? WHERE employee_id = ? AND voter_id = ?', [rating, comment || null, now, employeeId, voterId]);
    if (updated && updated.affectedRows === 0) {
      await pool.execute('INSERT INTO ratings (employee_id, voter_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?)', [employeeId, voterId, rating, comment || null, now]);
    }

    // return fresh summary
    const [rows] = await pool.query('SELECT rating FROM ratings WHERE employee_id = ?', [employeeId]);
    const count = rows.length;
    const avg = count ? (rows.reduce((s, r) => s + r.rating, 0) / count) : 0;
    return res.json({ ok: true, avg: Math.round(avg * 10) / 10, count, userRating: Number(rating) });
  } catch (err) {
    console.error('ratings POST error', err);
    return res.status(500).json({ error: 'Error interno' });
  }
});

// Eliminar valoración por votante
app.delete('/api/ratings', async (req, res) => {
  try {
    const { employeeId, voterId } = req.body;
    if (!employeeId || !voterId) return res.status(400).json({ error: 'employeeId y voterId son requeridos' });
    await pool.execute('DELETE FROM ratings WHERE employee_id = ? AND voter_id = ?', [employeeId, voterId]);
    const [rows] = await pool.query('SELECT rating FROM ratings WHERE employee_id = ?', [employeeId]);
    const count = rows.length; const avg = count ? (rows.reduce((s, r) => s + r.rating, 0) / count) : 0;
    return res.json({ ok: true, avg: Math.round(avg * 10) / 10, count });
  } catch (err) {
    console.error('ratings DELETE error', err);
    return res.status(500).json({ error: 'Error interno' });
  }
});

// ==========================
// Iniciar servidor
// ==========================
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`🚀 Backend corriendo en http://localhost:${PORT}`);
});