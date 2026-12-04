<?php
// Compila plantillas Blade con el compilador del propio proyecto y revisa la sintaxis del PHP que resulta
// (php -l no entiende Blade: un @endif de más solo falla al abrir la pantalla). No arranca la aplicación ni
// escribe en el proyecto: el PHP compilado va a una carpeta temporal.
// Uso: php compilar-blade.php <carpeta-del-proyecto> <archivo.blade.php>...
// Salida: JSON { "<archivo>": { "ok": bool, "error": "..." } }

$dir = $argv[1] ?? '';
$archivos = array_slice($argv, 2);
require $dir . '/vendor/autoload.php';

$tmp = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'panel-blade-' . getmypid();
@mkdir($tmp);
$compilador = new Illuminate\View\Compilers\BladeCompiler(new Illuminate\Filesystem\Filesystem(), $tmp);
$php = PHP_BINARY;
$resultado = [];

foreach ($archivos as $archivo) {
    $ruta = is_file($archivo) ? $archivo : $dir . DIRECTORY_SEPARATOR . $archivo;
    try {
        $compilado = $compilador->compileString(file_get_contents($ruta));
    } catch (Throwable $e) {
        // Componentes o directivas que necesitan la aplicación arrancada: no se puede comprobar aquí.
        $resultado[$archivo] = ['ok' => null, 'error' => 'No se pudo compilar sin arrancar la aplicación: ' . $e->getMessage()];
        continue;
    }
    $destino = $tmp . DIRECTORY_SEPARATOR . md5($archivo) . '.php';
    file_put_contents($destino, $compilado);
    $salida = [];
    exec(escapeshellarg($php) . ' -l ' . escapeshellarg($destino) . ' 2>&1', $salida, $codigo);
    $texto = trim(str_replace($destino, $archivo . ' (compilado)', implode("\n", $salida)));
    $resultado[$archivo] = $codigo === 0 ? ['ok' => true] : ['ok' => false, 'error' => $texto];
    @unlink($destino);
}
@rmdir($tmp);
echo json_encode($resultado, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
