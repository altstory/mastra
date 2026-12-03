$ErrorActionPreference = 'Stop'

$repoRoot = (git rev-parse --show-toplevel).Trim()
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) {
    throw 'Run this script from the AltFlow repository.'
}

Push-Location $repoRoot
try {
    $dirty = git status --porcelain
    if ($LASTEXITCODE -ne 0) {
        throw 'Unable to read the Git working tree status.'
    }
    if ($dirty) {
        throw 'The working tree must be clean. Commit and push the source before building its dependency image.'
    }

    $releaseSha = (git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or $releaseSha -notmatch '^[0-9a-f]{40}$') {
        throw 'Unable to read the current commit SHA.'
    }

    $image = "altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent-deps:$releaseSha"
    Write-Host "Building Linux/amd64 dependency image for $releaseSha"
    Write-Host "Image: $image"

    docker buildx build --platform linux/amd64 --pull `
        --file Dockerfile.dependencies `
        --build-arg "RELEASE_SHA=$releaseSha" `
        --tag $image `
        --push .
    if ($LASTEXITCODE -ne 0) {
        throw 'Dependency image build or push failed.'
    }

    Write-Host "Dependency image pushed: $image"
} finally {
    Pop-Location
}
