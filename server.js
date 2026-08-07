const express = require('express');
const multer = require('multer');
const AdmZip = require('adm-zip');
const cors = require('cors');
const path = require('path');
const fs = require('fs-extra');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const PROJECTS_DIR = path.join(__dirname, 'projects');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

fs.ensureDirSync(PROJECTS_DIR);
fs.ensureDirSync(UPLOADS_DIR);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { success: false, message: 'Too many requests' }
});
app.use('/api/', limiter);

function requireAuth(req, res, next) {
  const token = req.headers.authorization;
  if (!token || token !== ADMIN_PASSWORD) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  next();
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, unique + '-' + file.originalname);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() === '.zip') {
      cb(null, true);
    } else {
      cb(new Error('Only ZIP files allowed'));
    }
  }
});

// ========== ROUTES ==========

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.post('/api/auth', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    res.json({ success: true, token: ADMIN_PASSWORD });
  } else {
    res.status(401).json({ success: false, message: 'Invalid password' });
  }
});

app.post('/api/upload', requireAuth, upload.single('file'), async (req, res) => {
  try {
    const { slug, title, screenshot } = req.body;

    if (!slug || !/^[a-zA-Z0-9_-]+$/.test(slug)) {
      if (req.file) fs.removeSync(req.file.path);
      return res.status(400).json({ success: false, message: 'Invalid slug' });
    }

    const projectPath = path.join(PROJECTS_DIR, slug);

    if (await fs.pathExists(projectPath)) {
      if (req.file) fs.removeSync(req.file.path);
      return res.status(400).json({ success: false, message: 'Project slug already exists' });
    }

    // Save the original ZIP for download
    const zipDest = path.join(projectPath, '.source.zip');
    await fs.ensureDir(projectPath);
    await fs.copy(req.file.path, zipDest);

    // Extract for serving
    const zip = new AdmZip(req.file.path);
    zip.extractAllTo(projectPath, true);

    // Clean up uploaded temp file
    fs.removeSync(req.file.path);

    // Save metadata
    const meta = {
      slug,
      title: title || slug,
      screenshot: screenshot || '',
      description: req.body.description || '',
      externalUrl: req.body.externalUrl || '',
      srcDownloadUrl: req.body.srcDownloadUrl || '',
      createdAt: new Date().toISOString(),
      active: true
    };
    await fs.writeJson(path.join(projectPath, '.ngasih-meta.json'), meta);

    res.json({ success: true, message: 'Project uploaded', slug });
  } catch (err) {
    if (req.file) fs.removeSync(req.file.path);
    res.status(500).json({ success: false, message: err.message });
  }
});

// Download source ZIP
app.get('/api/download/:slug', async (req, res) => {
  try {
    const { slug } = req.params;
    const zipPath = path.join(PROJECTS_DIR, slug, '.source.zip');

    if (!await fs.pathExists(zipPath)) {
      return res.status(404).json({ success: false, message: 'Source not found' });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
    const stream = fs.createReadStream(zipPath);
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Admin: list all projects
app.get('/api/projects', requireAuth, async (req, res) => {
  try {
    const dirs = await fs.readdir(PROJECTS_DIR);
    const projects = [];

    for (const dir of dirs) {
      const projectPath = path.join(PROJECTS_DIR, dir);
      const stat = await fs.stat(projectPath);
      if (!stat.isDirectory()) continue;

      const metaPath = path.join(projectPath, '.ngasih-meta.json');
      let meta = { slug: dir, title: dir, active: true, createdAt: stat.ctime.toISOString(), screenshot: '' };

      if (await fs.pathExists(metaPath)) {
        meta = await fs.readJson(metaPath);
      }

      const files = await fs.readdir(projectPath, { recursive: true });
      const fileCount = files.filter(f => !f.startsWith('.') && !f.includes('.ngasih')).length;

      projects.push({
        slug: dir,
        title: meta.title,
        active: meta.active !== false,
        date: new Date(meta.createdAt).toLocaleDateString(),
        size: fileCount,
        screenshot: meta.screenshot || '',
        description: meta.description || '',
        externalUrl: meta.externalUrl || '',
        srcDownloadUrl: meta.srcDownloadUrl || ''
      });
    }

    res.json({ success: true, projects: projects.reverse() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Public: list only active projects
app.get('/api/projects/public', async (req, res) => {
  try {
    const dirs = await fs.readdir(PROJECTS_DIR);
    const projects = [];

    for (const dir of dirs) {
      const projectPath = path.join(PROJECTS_DIR, dir);
      const stat = await fs.stat(projectPath);
      if (!stat.isDirectory()) continue;

      const metaPath = path.join(projectPath, '.ngasih-meta.json');
      let meta = { slug: dir, title: dir, active: true, createdAt: stat.ctime.toISOString(), screenshot: '' };

      if (await fs.pathExists(metaPath)) {
        meta = await fs.readJson(metaPath);
      }

      if (meta.active === false) continue;

      const files = await fs.readdir(projectPath, { recursive: true });
      const fileCount = files.filter(f => !f.startsWith('.') && !f.includes('.ngasih')).length;

      projects.push({
        slug: dir,
        title: meta.title,
        date: new Date(meta.createdAt).toLocaleDateString(),
        size: fileCount,
        screenshot: meta.screenshot || '',
        description: meta.description || '',
        externalUrl: meta.externalUrl || '',
        srcDownloadUrl: meta.srcDownloadUrl || ''
      });
    }

    res.json({ success: true, projects: projects.reverse() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/projects/:slug/toggle', requireAuth, async (req, res) => {
  try {
    const { slug } = req.params;
    const metaPath = path.join(PROJECTS_DIR, slug, '.ngasih-meta.json');

    if (!await fs.pathExists(metaPath)) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    const meta = await fs.readJson(metaPath);
    meta.active = !meta.active;
    await fs.writeJson(metaPath, meta);

    res.json({ success: true, active: meta.active });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Edit project metadata
app.post('/api/projects/:slug/edit', requireAuth, async (req, res) => {
  try {
    const { slug } = req.params;
    const metaPath = path.join(PROJECTS_DIR, slug, '.ngasih-meta.json');

    if (!await fs.pathExists(metaPath)) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    const meta = await fs.readJson(metaPath);
    const { title, description, externalUrl, srcDownloadUrl, screenshot } = req.body;

    if (title !== undefined) meta.title = title;
    if (description !== undefined) meta.description = description;
    if (externalUrl !== undefined) meta.externalUrl = externalUrl;
    if (srcDownloadUrl !== undefined) meta.srcDownloadUrl = srcDownloadUrl;
    if (screenshot !== undefined) meta.screenshot = screenshot;

    meta.updatedAt = new Date().toISOString();
    await fs.writeJson(metaPath, meta);

    res.json({ success: true, message: 'Project updated' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/projects/:slug', requireAuth, async (req, res) => {
  try {
    const { slug } = req.params;
    const projectPath = path.join(PROJECTS_DIR, slug);

    if (!await fs.pathExists(projectPath)) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    await fs.remove(projectPath);
    res.json({ success: true, message: 'Project deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Serve projects with active check
app.use('/:slug', async (req, res, next) => {
  const { slug } = req.params;
  if (!slug || slug === 'api' || slug === 'css' || slug === 'js') return next();

  const projectPath = path.join(PROJECTS_DIR, slug);
  const metaPath = path.join(projectPath, '.ngasih-meta.json');

  if (!await fs.pathExists(projectPath)) return next();

  if (await fs.pathExists(metaPath)) {
    const meta = await fs.readJson(metaPath);
    if (meta.active === false) {
      return res.status(403).send(`
        <html><body style="background:#0c0c14;color:#ef4444;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
        <div style="text-align:center;"><h1>Project disabled</h1><p>This project has been disabled by the admin.</p></div></body></html>
      `);
    }
  }

  express.static(projectPath)(req, res, next);
});

// Default: serve admin panel
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ success: false, message: err.message });
});

app.listen(PORT, () => {
  console.log(`Ngasih Host running on port ${PORT}`);
});
