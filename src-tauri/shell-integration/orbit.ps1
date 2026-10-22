# Orbit shell integration for PowerShell (dot-sourced at startup).
if (-not $Global:__OrbitLoaded) {
    $Global:__OrbitLoaded = $true
    $Global:__OrbitUserPrompt = $function:prompt
    function Global:prompt {
        $code = if ($?) { 0 } else { if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 } }
        $e = [char]27; $bel = [char]7
        $cwd = (Get-Location).ProviderPath -replace '\\', '/'
        if (-not $cwd.StartsWith('/')) { $cwd = '/' + $cwd }
        $prefix = "$e]133;D;$code$bel$e]7;file://$env:COMPUTERNAME$([uri]::EscapeUriString($cwd))$bel$e]133;A$bel"
        $user = & $Global:__OrbitUserPrompt
        return "$prefix$user$e]133;B$bel"
    }
}
