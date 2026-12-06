param(
    [Parameter(Mandatory)] [string] $Blender,
    [Parameter(Mandatory)] [string] $Scratch
)
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'brighella.py'
$glb = Join-Path $Scratch 'brighella.glb'
$env:BLENDER_USER_RESOURCES = Join-Path $Scratch 'user'
$env:BLENDER_USER_CONFIG = Join-Path $Scratch 'user\config'
$env:BLENDER_USER_SCRIPTS = Join-Path $Scratch 'user\scripts'
$env:BLENDER_USER_EXTENSIONS = Join-Path $Scratch 'user\extensions'
$env:BLENDER_USER_DATAFILES = Join-Path $Scratch 'user\datafiles'
$env:TEMP = $Scratch
$env:TMP = $Scratch
$env:CUDA_VISIBLE_DEVICES = '-1'
$env:OMP_NUM_THREADS = '4'
$env:OPENBLAS_NUM_THREADS = '4'
$nv = (Get-Command nvidia-smi.exe).Source

# Windows names process parentage by PID; keep only the Blender ancestry, never the shell or the sampler.
function Sample-BlenderTree($Root, [string] $Phase) {
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($Root)
    $todo = [System.Collections.Generic.Queue[int]]::new()
    $todo.Enqueue($Root)
    while ($todo.Count -gt 0) {
        $id = $todo.Dequeue()
        Get-CimInstance Win32_Process -Filter "ParentProcessId = $id" | ForEach-Object {
            if ($ids.Add($_.ProcessId)) { $todo.Enqueue($_.ProcessId) }
        }
    }
    $processIds = [int[]]::new($ids.Count)
    $ids.CopyTo($processIds)
    $live = @(Get-Process -Id $processIds -ErrorAction SilentlyContinue)
    [pscustomobject]@{
        phase = $Phase; utc = [datetime]::UtcNow.ToString('o'); rootPid = $Root
        pids = ($live.Id -join ';')
        workingSetBytes = [long](($live | Measure-Object WorkingSet64 -Sum).Sum)
        privateBytes = [long](($live | Measure-Object PrivateMemorySize64 -Sum).Sum)
    }
}

$samples = [System.Collections.Generic.List[object]]::new()
$phases = [System.Collections.Generic.List[object]]::new()
$gpu = Start-Process -FilePath $nv -ArgumentList '-i 0 --query-gpu=timestamp,index,memory.used --format=csv,noheader,nounits -lms 200' `
    -RedirectStandardOutput (Join-Path $Scratch 'gpu-device.csv') `
    -RedirectStandardError (Join-Path $Scratch 'gpu-stderr.txt') -NoNewWindow -PassThru
try {
    Start-Sleep -Milliseconds 800
    foreach ($phase in @('build', 'inspect')) {
        $log = Join-Path $Scratch "$phase.txt"
        $err = Join-Path $Scratch "$phase-stderr.txt"
        $args = "-b --factory-startup --disable-autoexec -t 4 --python-exit-code 1 -P `"$script`" -- $phase `"$glb`""
        if ($phase -eq 'inspect') { $args += " `"$Scratch`"" }
        $samples.Add([pscustomobject]@{
            phase = "$phase baseline"; utc = [datetime]::UtcNow.ToString('o'); rootPid = $null
            pids = ''; workingSetBytes = 0; privateBytes = 0
        })
        $wall = [Diagnostics.Stopwatch]::StartNew()
        $utc = [datetime]::UtcNow.ToString('o')
        $root = Start-Process -FilePath $Blender -ArgumentList $args -WorkingDirectory $Scratch `
            -RedirectStandardOutput $log -RedirectStandardError $err -NoNewWindow -PassThru
        try {
            # Start-Process with redirected files returns a PID-backed Process.
            # Retain its process handle before exit so ExitTime/ExitCode remain accessible.
            $null = $root.Handle
            while (-not $root.HasExited) {
                if ($wall.Elapsed.TotalSeconds -gt 150) { throw "Timed out: $phase" }
                $sample = Sample-BlenderTree $root.Id $phase
                if ($sample.pids) { $samples.Add($sample) }
                Start-Sleep -Milliseconds 100
            }
            $root.WaitForExit()
            $watch = $wall.Elapsed.TotalSeconds
            $end = $root.ExitTime.ToUniversalTime().ToString('o')
            $phases.Add([pscustomobject]@{ phase = $phase; startUtc = $utc; exitUtc = $end; wallSeconds = $watch; pid = $root.Id; exitCode = $root.ExitCode })
            if ($root.ExitCode -ne 0) { throw "Blender $phase exited $($root.ExitCode)" }
        } finally {
            if (-not $root.HasExited) { Stop-Process -Id $root.Id }
        }
    }
} finally {
    if (-not $gpu.HasExited) { Stop-Process -Id $gpu.Id }
    $samples | Export-Csv -NoTypeInformation (Join-Path $Scratch 'blender-process.csv')
    ConvertTo-Json -InputObject ($phases.ToArray()) | Set-Content -Encoding UTF8 (Join-Path $Scratch 'run.json')
}
