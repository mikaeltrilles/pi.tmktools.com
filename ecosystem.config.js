module.exports = {
  apps: [
    {
      name: 'pi-tmktools',
      script: './server.js',
      args: '--port 3001',
      cwd: '/home/vote1550/pi.tmktools.com',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      restart_delay: 3000,
      // Le serveur garde toutes les décimales en mémoire (≈ 1 octet par chiffre) et en
      // relit une copie à chaque palier : à 175 M de décimales, 1G provoquait une boucle
      // de redémarrages (763). 3G laisse de la marge au-delà de 500 M de décimales.
      max_memory_restart: '3G',
      kill_timeout: 10000,
      env: {
        NODE_ENV: 'production',
      },
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      error_file: './logs/pi-tmktools-error.log',
      out_file: './logs/pi-tmktools-out.log',
      exp_backoff_restart_delay: 100,
    },
  ],
};
